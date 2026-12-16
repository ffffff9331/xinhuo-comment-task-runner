"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const background = fs.readFileSync(path.join(__dirname, "..", "src", "background.js"), "utf8");

function declaration(source, name) {
  const match = new RegExp(`^(?:async )?function ${name}\\(`, "m").exec(source);
  assert.ok(match, `Missing function: ${name}`);
  const next = /^(?:async )?function \w+\(/gm;
  next.lastIndex = match.index + match[0].length;
  const end = next.exec(source)?.index ?? source.length;
  return source.slice(match.index, end);
}

test("inspectInterruptedXinhuoOrder retries while reward panel is still hydrating and resolves completed state", async () => {
  const task = {
    taskKey: "/tasks/b52d7e4a-710a-4c84-87c4-43f05562a634",
    detailPath: "/tasks/b52d7e4a-710a-4c84-87c4-43f05562a634",
    tweetUrl: "https://x.com/Drhan_fans/status/2133102984263577818",
    claimed: true
  };
  const responses = [
    { ok: false, inspectionState: "unknown", message: "订单面板尚未加载", inspectionLoading: true },
    { ok: false, inspectionState: "unknown", message: "订单面板仍在加载，保留原订单", inspectionLoading: true },
    {
      ok: true,
      inspectionState: "completed",
      claimed: true,
      task: {
        ...task,
        officialState: { kind: "confirmed", final: true, success: true, message: "薪火状态已更新：已到账奖励" }
      },
      message: "薪火状态已更新：已到账奖励"
    }
  ];
  let calls = 0;
  let delays = 0;
  const context = vm.createContext({
    URL, console,
    runtimeState: { runId: "r-hydrate", manuallyStopped: false },
    XINHUO_TASKS_URL: "https://xinhuo123.com/tasks",
    normalizeXinhuoTaskPath: (value) => String(value || "").replace(/^https:\/\/xinhuo123\.com/, ""),
    normalizeTweetUrl: (value) => String(value || ""),
    getOrCreateXinhuoTab: async () => ({ id: 3, url: "https://xinhuo123.com/tasks" }),
    assertXinhuoTab() {},
    chrome: {
      tabs: {
        update: async (_id, props) => ({ id: 3, url: props.url })
      }
    },
    waitForTabComplete: async () => true,
    delay: async () => { delays += 1; },
    sendToTab: async () => responses[Math.min(calls++, responses.length - 1)],
    mergeXinhuoTask: (...items) => Object.assign({}, ...items)
  });
  vm.runInContext(declaration(background, "inspectInterruptedXinhuoOrder"), context);

  const result = await context.inspectInterruptedXinhuoOrder(task);
  assert.equal(result.kind, "completed");
  assert.equal(calls, 3);
  assert.equal(delays, 2);
  assert.match(result.message, /已到账奖励/);
});

test("inspectInterruptedXinhuoOrder does not retry non-loading unknown inspection results", async () => {
  const task = {
    taskKey: "/tasks/b52d7e4a-710a-4c84-87c4-43f05562a634",
    detailPath: "/tasks/b52d7e4a-710a-4c84-87c4-43f05562a634",
    tweetUrl: "https://x.com/Drhan_fans/status/2133102984263577818",
    claimed: true
  };
  let calls = 0;
  let delays = 0;
  const context = vm.createContext({
    URL, console,
    runtimeState: { runId: "r-mismatch", manuallyStopped: false },
    XINHUO_TASKS_URL: "https://xinhuo123.com/tasks",
    normalizeXinhuoTaskPath: (value) => String(value || "").replace(/^https:\/\/xinhuo123\.com/, ""),
    normalizeTweetUrl: (value) => String(value || ""),
    getOrCreateXinhuoTab: async () => ({ id: 3, url: `https://xinhuo123.com${task.detailPath}` }),
    assertXinhuoTab() {},
    chrome: { tabs: { update: async () => ({ id: 3, url: `https://xinhuo123.com${task.detailPath}` }) } },
    waitForTabComplete: async () => true,
    delay: async () => { delays += 1; },
    sendToTab: async () => {
      calls += 1;
      return { ok: false, inspectionState: "unknown", message: "订单目标推文身份不匹配" };
    },
    mergeXinhuoTask: (...items) => Object.assign({}, ...items)
  });
  vm.runInContext(declaration(background, "inspectInterruptedXinhuoOrder"), context);

  const result = await context.inspectInterruptedXinhuoOrder(task);
  assert.equal(result.kind, "unknown");
  assert.equal(calls, 1);
  assert.equal(delays, 0);
});
