"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const post = "https://x.com/fixture/status/123";
const task = { taskKey: "/tasks/current", detailPath: "/tasks/current", tweetUrl: post, claimed: true, taskType: "评论" };
const fixtureSource = fs.readFileSync(path.join(__dirname, "session-api-key.test.cjs"), "utf8");
const worker = new Function("require", "__dirname", fixtureSource.slice(0, fixtureSource.indexOf('test("legacy key')) + "\nreturn fixture;")(require, __dirname);

async function activeWorker(mode = "debug", patch = {}) {
  const h = await worker();
  Object.assign(h.state(), { running: true, mode, runId: "current", windowId: 1, xinhuoTabId: 7, xTabId: 9,
    currentTask: { ...task, ...patch } });
  return h;
}

test("a filled draft cannot enter the posted reply history", async () => {
  const h = await activeWorker();
  await h.context.recordReplyHistory({ ok: true, mode: "fill", replyText: "preview" });
  assert.equal((await h.context.queryTweetReplyHistory({ url: post }, task)).replied, false);
  await h.context.recordReplyHistory({ ok: true, mode: "post", verify: { ok: true }, replyText: "sent" });
  assert.equal((await h.context.queryTweetReplyHistory({ url: post }, task)).replied, true);
});

test("debug reply pauses its step queue after a fill or with automatic submit disabled", async () => {
  for (const [mode, auto] of [["fill", true], ["post", false], ["post", true]]) {
    const h = await activeWorker();
    h.context.getSettings = async () => ({ aiApiKey: "fixture", replyMode: mode, autoSubmitXinhuo: auto });
    h.context.resolveCurrentXinhuoXTab = async () => ({ id: 9 });
    for (const fn of ["focusXinhuoXTab", "waitForTabComplete", "delay"]) h.context[fn] = async () => {};
    h.context.sendToTab = async () => ({ ok: true, mode, message: "fixture reply result" });
    const result = await h.context.debugRunXinhuoXReply();
    assert.equal(result.ok, true);
    assert.equal(Boolean(result.queueFinished), mode === "fill" || !auto);
  }
});

test("a settings change during X hydration takes effect before debug reply dispatch", async () => {
  const h = await activeWorker();
  let mode = "post", dispatched;
  h.context.getSettings = async () => ({ aiApiKey: "fixture", actionDelayMs: 1, replyMode: mode, autoSubmitXinhuo: true });
  h.context.resolveCurrentXinhuoXTab = async () => ({ id: 9 });
  h.context.focusXinhuoXTab = h.context.waitForTabComplete = async () => {};
  h.context.delay = async () => { mode = "fill"; };
  h.context.sendToTab = async (_id, payload) => { dispatched = payload.settings.replyMode; return { ok: true, mode: dispatched }; };
  assert.equal((await h.context.debugRunXinhuoXReply()).queueFinished, true);
  assert.equal(dispatched, "fill");
});

test("automatic verification does not write when disabled during the detail reload", async () => {
  const h = await activeWorker("auto");
  let autoSubmitXinhuo = true;
  h.context.getSettings = async () => ({ aiApiKey: "fixture", actionDelayMs: 1, replyMode: "post", autoSubmitXinhuo });
  h.context.chrome.tabs.get = async id => ({ id, windowId: 1, url: detailUrl });
  h.context.chrome.tabs.update = async () => {};
  h.context.chrome.tabs.reload = async () => { autoSubmitXinhuo = false; };
  h.context.getSiteOpenedTargetXTab = async () => ({ id: 9 });
  for (const fn of ["focusXinhuoXTab", "waitForTabComplete", "delay", "maintainXinhuoXForeground"]) h.context[fn] = async () => {};
  const actions = [];
  h.context.sendToTab = async (_id, payload) => {
    actions.push(payload.type);
    if (payload.type === "RUN_X_REPLY") return { ok: true, mode: "post" };
    if (payload.type === "COMPLETE_X_TASK_WIDGET") return { ok: false, submissionAttempted: false };
    return { ok: true, final: true };
  };
  h.context.waitForXinhuoFinalVerification = async () => ({});
  h.context.finishXinhuoOfficialResult = async () => ({});
  await h.context.runNextXinhuoTask("test", { resumeTabId: 7, resumeTask: task });
  assert.deepEqual(actions.slice(0, 2), ["RUN_X_REPLY", "COMPLETE_X_TASK_WIDGET"]);
  assert.ok(!actions.includes("XINHUO_CONFIRM_AND_WAIT_VERIFICATION"));
});

test("STOP and worker restore keep an unknown verification protected until a matching terminal receipt", async () => {
  for (const type of ["COMPLETE_X_TASK_WIDGET", "XINHUO_CONFIRM_AND_WAIT_VERIFICATION"]) {
    const h = await activeWorker("auto", { platform: "xinhuo" });
    const tab = { id: 7, windowId: 1, url: detailUrl, status: "complete" };
    let writes = 0, scans = 0, finished = false;
    h.context.chrome.tabs.get = async () => tab;
    h.context.chrome.tabs.query = async () => [tab];
    h.context.chrome.tabs.sendMessage = async (_id, payload) => {
      if (payload.type === type) { writes++; throw Error("message port closed"); }
      if (payload.type === "XINHUO_INSPECT_CURRENT_TASK") return { ok: true,
        inspectionState: finished ? "completed" : "claimed", task };
      return { ok: true };
    };
    h.context.runNextXinhuoTask = async () => { scans++; return { ok: true }; };
    assert.equal((await h.context.sendToTab(type === "COMPLETE_X_TASK_WIDGET" ? 9 : 7, { type, runId: "current", task })).uncertain, true);
    await h.context.stopXinhuoRun();
    await h.context.restoreRuntimeState();
    assert.equal(h.state().uncertainAction?.type, type);
    assert.equal((await h.send({ type: "DEBUG_XINHUO_COMPLETE_X_TASK", manualSubmit: true, clientWindowId: 1 })).ok, false);
    assert.equal((await h.send({ type: "START_RUN", clientWindowId: 1 })).ok, false);
    assert.equal(scans, 0);
    finished = true;
    assert.equal((await h.send({ type: "START_RUN", clientWindowId: 1 })).ok, true);
    assert.deepEqual([writes, scans], [1, 1]);
  }
});

test("step 4 and step 5 never dispatch actions for unclaimed details", async () => {
  const h = await activeWorker("debug", { claimed: false });
  let actions = 0;
  h.context.resolveCurrentXinhuoXTab = async () => { actions++; return { id: 9 }; };
  for (const fn of ["focusXinhuoXTab", "waitForTabComplete", "delay", "maintainXinhuoXForeground"]) h.context[fn] = async () => {};
  h.context.sendToTab = async () => { actions++; return { ok: true }; };
  assert.equal((await h.context.debugRunXinhuoXReply()).ok, false);
  assert.equal((await h.context.debugCompleteXinhuoXTask()).ok, false);
  assert.equal(actions, 0);
});

function xPage(extra, fake = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../src/content/x.js"), "utf8");
  const c = vm.createContext({ Date, URL, console,
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true, replyText: "test reply" }) } },
    location: { href: post },
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    ...fake });
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, () => extra + "\n})();"), c);
  return c;
}

test("the selected X article must own the exact target permalink", () => {
  function article(url) {
    const node = { getBoundingClientRect: () => ({ width: 200, height: 100 }) };
    const link = { href: url, closest: selector => selector === "article" ? node : null, querySelector: () => ({}) };
    node.querySelectorAll = () => [link];
    return node;
  }
  const parent = article("https://x.com/fixture/status/99"), target = article(post);
  let displayed = [parent, target];
  const c = xPage("globalThis.choose = findMainTweetArticle;", { document: { querySelector: () => parent, querySelectorAll: () => displayed } });
  assert.equal(c.choose(), target);
  displayed = [parent];
  assert.equal(c.choose(), null);
});

test("the current account's parent post does not count as a reply to the task target", () => {
  const article = (handle, innerText) => ({ innerText, closest: () => null, getBoundingClientRect: () => ({ width: 200, height: 100 }),
    querySelectorAll: () => [{ getAttribute: () => "/" + handle }] });
  const parent = article("me", "Parent"), target = article("fixture", "Target"), reply = article("me", "A later reply");
  let displayed = [parent, target];
  const c = xPage("globalThis.find = findVisibleOwnReplyArticle;", { document: { querySelectorAll: () => displayed } });
  assert.equal(c.find("@me", target, "Target"), null);
  displayed = [parent, target, reply];
  assert.equal(c.find("@me", target, "Target")?.article, reply);
});

test("a required like that was not confirmed blocks AI and the reply", async () => {
  let writes = 0;
  const c = xPage(`
    globalThis.reply = runReply;
    activeRunId = "run";
    function waitForPageReady() {}
    function assertNotLoginWall() {}
    function scrapeCurrentTweet() { return { url: location.href }; }
    function simulateReadingBeforeReply() {}
    function inferTaskActions() { return { needsComment: true, needsLike: true }; }
    function likeCurrentTweetIfNeeded() { return { ok: false, message: "like not applied" }; }
    function detectExistingReplyBeforeWriting() { return { replied: false }; }
    function openReplyComposer() { writes(); }
    function fillReplyText() { writes(); }
  `, { writes: () => writes++ });
  assert.equal((await c.reply(task, { replyMode: "fill" })).ok, false);
  assert.equal(writes, 0);
});

test("closing an editor alone is not a send receipt; a new success status is", async () => {
  let clock = 0, shown = [];
  const c = xPage(`
    globalThis.receipt = (before) => waitForReplySuccess(100, 10, { before });
    function hasAccountRestrictionBanner() { return false; }
    function getReplyDraftState() { return { hasDraft: false }; }
    function wait() { advance(); }
  `, {
    Date: class extends Date { static now() { return clock; } },
    document: { querySelectorAll: () => shown }, advance: () => { clock += 10; }
  });
  assert.equal((await c.receipt(new Map())).ok, false);
  const status = { innerText: "Your post was sent", getBoundingClientRect: () => ({ width: 200, height: 60 }) };
  shown = [status];
  assert.equal((await c.receipt(new Map([[status, status.innerText]]))).ok, false);
  assert.equal((await c.receipt(new Map())).ok, true);
});

const snapshotKey = "xinhuoAutoRunStateV1";
const detailUrl = "https://xinhuo123.com" + task.detailPath;

test("worker recovery still delivers the exact read-only order check after two restores", async () => {
  const h = await activeWorker("auto");
  h.state().completed = 2;
  h.local[snapshotKey] = JSON.parse(JSON.stringify(h.state()));
  h.context.chrome.tabs.get = async id => ({ id, windowId: 1, url: detailUrl, status: "complete" });
  let inspected = 0, scanned = 0;
  h.context.chrome.tabs.sendMessage = async (_id, payload) => {
    if (payload.type === "XINHUO_INSPECT_CURRENT_TASK") {
      inspected++;
      assert.equal(payload.task.taskKey, task.taskKey);
      return { ok: true, claimed: true, task: { ...task, officialState: { kind: "confirmed", final: true, success: true } } };
    }
    assert.equal(payload.type, "CANCEL_XINHUO_RUN");
    return { ok: true };
  };
  h.context.runNextXinhuoTask = async () => { scanned++; };
  await h.context.restoreRuntimeState();
  await h.read("runtimeStateWriteTail");
  await h.context.restoreRuntimeState();
  assert.equal((await h.context.sendToTab(7, { type: "RUN_X_REPLY", runId: "current", task })).cancelled, true);
  await h.context.handleXinhuoKeepaliveTick();
  assert.equal(inspected, 1);
  assert.equal(scanned, 1);
  assert.equal(h.state().completed, 3);
  assert.equal(h.state().currentTask, null);
});

test("concurrent recovery reuses the exact detail in the original window and settles only once", async () => {
  const h = await activeWorker("auto");
  Object.assign(h.state(), { running: false, mode: "idle", stage: "interrupted_not_resumed", resumePending: true });
  const details = { id: 8, windowId: 1, url: detailUrl };
  const marketplace = { id: 7, windowId: 1, url: "https://xinhuo123.com/tasks" };
  h.context.chrome.tabs.get = async id => id === 7 ? marketplace : details;
  h.context.chrome.tabs.query = async () => [marketplace, details];
  let reads = 0, scans = 0;
  h.context.chrome.tabs.sendMessage = async (id, payload) => {
    assert.equal(id, 8);
    if (payload.type === "XINHUO_INSPECT_CURRENT_TASK") {
      reads++;
      await new Promise(resolve => setImmediate(resolve));
      return { ok: true, claimed: true, task: { ...task, officialState: { kind: "confirmed", final: true, success: true } } };
    }
    assert.equal(payload.type, "CANCEL_XINHUO_RUN");
    return { ok: true };
  };
  h.context.runNextXinhuoTask = async () => { scans++; };
  await Promise.all([h.context.handleXinhuoKeepaliveTick(), h.context.handleXinhuoKeepaliveTick()]);
  assert.deepEqual([reads, scans, h.state().completed], [1, 1, 1]);
  assert.equal(h.actions.some(([name]) => name === "navigation"), false);
});

test("STOP preserves a known unresolved order, without reviving it on worker restore", async () => {
  const h = await activeWorker("auto", { platform: "xinhuo", source: "xinhuo_task_detail" });
  h.state().stage = "waiting_verification_result";
  await h.context.stopXinhuoRun();
  assert.equal(h.state().running, false);
  assert.equal(h.state().currentTask?.taskKey, task.taskKey);
  await h.context.restoreRuntimeState();
  assert.equal(h.state().manuallyStopped, true);
  assert.equal(h.state().running, false);
  assert.equal(h.state().currentTask?.taskKey, task.taskKey);
});

test("restarting an expired marketplace scan retains the current round accounting", async () => {
  const h = await activeWorker("auto");
  const url = "https://xinhuo123.com/tasks";
  Object.assign(h.state(), { currentTask: null, stage: "selecting_task", marketplaceNoClaimSince: Date.now() - 360000,
    completed: 2, failed: 1, attempts: 4, attemptedTasks: [{ key: "/tasks/old", expiresAt: Date.now() + 50000 }] });
  h.context.chrome.runtime.getPlatformInfo = async () => ({});
  h.context.chrome.tabs.get = async id => ({ id, windowId: 1, url, status: "complete" });
  h.context.chrome.tabs.reload = async () => {};
  let next;
  const started = new Promise(resolve => { next = resolve; });
  h.context.runNextXinhuoTask = async () => next(h.state());
  await h.context.handleXinhuoKeepaliveTick();
  const state = await started;
  assert.deepEqual([state.completed, state.failed, state.attempts], [2, 1, 4]);
  assert.equal(state.attemptedTasks[0].key, "/tasks/old");
});

test("a closed marketplace tab during reload still starts the same round", async () => {
  const h = await activeWorker("auto");
  Object.assign(h.state(), { currentTask: null, stage: "selecting_task", marketplaceNoClaimSince: Date.now() - 360000,
    completed: 2, failed: 1, attempts: 4 });
  h.context.chrome.tabs.reload = async () => { throw Error("No tab with id"); };
  let next;
  h.context.runNextXinhuoTask = async () => { next = h.state(); return { ok: true }; };
  await h.context.handleXinhuoKeepaliveTick();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(next, "closed marketplace tab must not leave the round paused forever");
  assert.deepEqual([next.completed, next.failed, next.attempts, next.xinhuoTabId], [2, 1, 4, null]);
});

test("a closed run window rejects new claim authorization before persisting intent", async () => {
  const h = await activeWorker("auto");
  h.state().currentTask = null;
  h.context.chrome.tabs.get = async id => ({ id, windowId: 1, url: detailUrl });
  h.context.chrome.tabs.sendMessage = async () => ({ ok: true, claimProtocol: 1, path: task.taskKey });
  h.context.getSettings = async () => ({ aiApiKey: "fixture", replyMode: "post", autoSubmitXinhuo: true, runWindowEnabled: true,
    runWindowStart: "00:00", runWindowEnd: "00:01" });
  h.context.Date = class extends Date { getHours() { return 12; } getMinutes() { return 0; } };
  const result = await h.context.recordXinhuoClaimIntent({ runId: "current", task }, {
    url: detailUrl, tab: { id: 7, windowId: 1 }, frameId: 0
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /运行时段/);
  assert.equal(h.state().uncertainAction, undefined);
});

test("rejected combined settings write does not replace a previously saved API key", async () => {
  const h = await worker();
  await h.get();
  const before = h.local.xinhuoAiApiKeyV1;
  h.hooks.localSet = values => { if (values.settings) throw Error("mock disk failure"); };
  const result = await h.save({ aiApiKey: "new-value", aiModel: "updated-model" });
  assert.equal(result.ok, false);
  assert.equal(h.local.xinhuoAiApiKeyV1, before);
});

test("tab closure during official verification releases the run lock but keeps the same order", async () => {
  const h = await activeWorker("auto");
  h.context.delay = async () => {};
  h.context.chrome.tabs.reload = async () => { throw Error("No tab with id"); };
  const outcome = await h.context.waitForXinhuoFinalVerification(7, "current", {}, { ok: true, final: false });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.paused, true);
  assert.equal(h.state().running, false);
  assert.equal(h.state().currentTask.taskKey, task.taskKey);
});

test("a conflicting official status or an ambiguous failed label is not counted as a terminal result", () => {
  const script = fs.readFileSync(path.join(__dirname, "../src/content/xinhuo.js"), "utf8");
  const c = vm.createContext({ URL, Date, location: { pathname: task.detailPath },
    chrome: { runtime: { onMessage: { addListener() {} } } },
    document: { querySelectorAll: () => [] } });
  vm.runInContext(script.replace(/\}\)\(\);\s*$/, "globalThis.classify = getSubmissionState;\n})();"), c);
  assert.notEqual(c.classify("奖励已到账\n订单已过期", { strict: true })?.final, true);
  assert.notEqual(c.classify("核验失败", { strict: true })?.final, true);
  assert.equal(c.classify("订单已过期", { strict: true })?.kind, "failed");
  assert.equal(c.classify("奖励已到账", { strict: true })?.kind, "confirmed");
});

test("a final reward label contradicting an active order control is not completion", () => {
  const node = innerText => ({ innerText, getAttribute: () => null, getBoundingClientRect: () => ({ width: 200, height: 60 }) });
  const status = node("奖励已到账"), button = node("放弃订单");
  const panel = { ...node("奖励已到账\n放弃订单"), querySelectorAll: selector => selector.startsWith("button") ? [button] : [status, button] };
  const c = vm.createContext({ URL, Date, location: { pathname: task.detailPath },
    chrome: { runtime: { onMessage: { addListener() {} } } },
    document: { querySelectorAll: () => [panel] } });
  const script = fs.readFileSync(path.join(__dirname, "../src/content/xinhuo.js"), "utf8");
  vm.runInContext(script.replace(/\}\)\(\);\s*$/, "globalThis.classify = getSubmissionState;\n})();"), c);
  assert.equal(c.classify()?.kind, "unknown");
});

test("an uninitialized sidebar cannot write settings, and editing one field omits the saved key", async () => {
  const script = fs.readFileSync(path.join(__dirname, "../src/debug/debug.js"), "utf8");
  const start = script.indexOf("async function saveSettings()");
  const sent = [];
  const c = vm.createContext({
    commandGeneration: 0, settingsDirty: true, loadedSettingsFields: null,
    readSettings: () => ({ aiApiKey: "", aiModel: "edited" }),
    requestCustomAIHostPermission: async () => true,
    showSaveStatus() {}, renderSettings() {},
    chrome: { runtime: { sendMessage: async message => {
      sent.push(message);
      return { ok: true, settings: { aiApiKey: "do-not-replace", aiModel: "edited" } };
    } } }
  });
  vm.runInContext(script.slice(start, script.indexOf("function readSettings()", start)), c);
  assert.equal(await c.saveSettings(), false);
  assert.equal(sent.length, 0);
  c.loadedSettingsFields = { aiApiKey: "", aiModel: "before-edit" };
  assert.equal(await c.saveSettings(), true);
  assert.equal(sent.length, 1);
  assert.equal(Object.hasOwn(sent[0].settings, "aiApiKey"), false);
  assert.equal(sent[0].settings.aiModel, "edited");
});

test("a second sidebar save overrides a pending toggle even when it returns to the original value", async () => {
  const script = fs.readFileSync(path.join(__dirname, "../src/debug/debug.js"), "utf8");
  const start = script.indexOf("async function saveSettings()");
  let ui = true, finishFirst;
  const firstWrite = new Promise(resolve => { finishFirst = resolve; });
  const writes = [];
  const c = vm.createContext({ commandGeneration: 0, settingsDirty: true,
    loadedSettingsFields: { autoSubmitXinhuo: false },
    readSettings: () => ({ autoSubmitXinhuo: ui }), showSaveStatus() {}, renderSettings() {},
    chrome: { runtime: { sendMessage: async message => {
      writes.push(message.settings.autoSubmitXinhuo);
      if (writes.length === 1) await firstWrite;
      return { ok: true, settings: message.settings };
    } } }
  });
  vm.runInContext(script.slice(start, script.indexOf("function readSettings()", start)), c);
  const enabling = c.saveSettings();
  ui = false;
  const disabling = c.saveSettings();
  finishFirst();
  assert.deepEqual(await Promise.all([enabling, disabling]), [true, true]);
  assert.deepEqual(writes, [true, false]);
});
