const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (name) => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const endpoint = "https://api.vayne.cc.cd/v1/responses";
const engine = read("src/reply-engine.js");
const background = read("src/background.js");

function slowRelay(calls, validationMs = 0) {
  let now = 1000;
  const requests = [];
  const context = vm.createContext({
    URL, console, AbortController,
    Date: class extends Date { static now() { return now; } },
    setTimeout: () => 1, clearTimeout() {},
    chrome: { runtime: { getURL: path => `chrome-extension://fixture/${path}` } },
    async fetch(url) {
      if (url.startsWith("chrome-extension:")) return { ok: true, text: async () => "" };
      const [duration, status] = calls[requests.length];
      requests.push(now);
      now += duration;
      return { ok: status === 200, status, text: async () => JSON.stringify({ output_text: "愿彼此多一点沟通，少些误会" }) };
    }
  });
  vm.runInContext(engine, context);
  context.delay = async ms => { now += ms; };
  if (validationMs) {
    const validate = context.validateFinalReplyText;
    context.validateFinalReplyText = (...args) => { now += validationMs; return validate(...args); };
  }
  const generate = () => context.generateLighthouseAIReply({ apiKey: "fixture" }, { text: "善意的提醒引发了误会" }, { timeout: 120000, minChineseChars: 10 });
  return { generate, requests };
}

test("slow 500s share one generation deadline and late successful text is discarded", async () => {
  const relay = slowRelay([[35000, 500], [35000, 500], [35000, 500], [35000, 200]]);
  await assert.rejects(relay.generate(), error => error.failureType === "ai_timeout" && error.diagnostics.some(item => item.reason === "api_error"));
  assert.equal(relay.requests.length, 4);
});

test("a retry is not started once its backoff reaches the generation deadline", async () => {
  const relay = slowRelay([[119800, 500], [10, 200]]);
  await assert.rejects(relay.generate(), error => error.failureType === "ai_timeout");
  assert.equal(relay.requests.length, 1);
});

test("a fast transient 500 can still produce a valid reply within the shared deadline", async () => {
  const relay = slowRelay([[100, 500], [100, 200]]);
  assert.equal((await relay.generate()).replyText, "愿彼此多一点沟通，少些误会");
  assert.equal(relay.requests.length, 2);
});

test("a reply crossing the generation deadline during validation is not returned", async () => {
  const relay = slowRelay([[119999, 200]], 2);
  await assert.rejects(relay.generate(), error => error.failureType === "ai_timeout");
  assert.equal(relay.requests.length, 1);
});

function declaration(source, name) {
  const match = new RegExp(`^(?:async )?function ${name}\\(`, "m").exec(source);
  assert.ok(match, name);
  const next = /^(?:async )?function \w+\(/gm;
  next.lastIndex = match.index + match[0].length;
  const end = next.exec(source)?.index ?? source.length;
  return source.slice(match.index, end);
}
function settingsContext() {
  const context = vm.createContext({
    URL, console, importScripts() {},
    chrome: { runtime: { getURL: (p) => p } }
  });
  const start = background.indexOf("const DEFAULT_SETTINGS =");
  const end = background.indexOf("\n};", start) + 3;
  vm.runInContext(background.slice(0, end), context);
  for (const name of ["migrateSettings", "normalizeSettings",
    background.includes("function normalizeClockTime(") ? "normalizeClockTime" : "normalizeClock"]) {
    vm.runInContext(declaration(background, name), context);
  }
  return context;
}

test("all provider aliases use the fixed Responses endpoint and chosen model", async () => {
  const requests = [];
  const context = vm.createContext({
    URL, console, AbortController, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      requests.push({ url, options, body: JSON.parse(options.body) });
      return { ok: true, text: async () => JSON.stringify({ output_text: "reply" }) };
    }
  });
  vm.runInContext(engine, context);
  for (const provider of ["openai", "gpt-5-nano", "gpt-5.6-terra", "deepseek", "grok", "gemini", "gemini-flash"]) {
    assert.equal(await context.callAIProvider(provider, "test-key", "prompt", "tweet", {
      model: "chosen-model", apiUrl: endpoint
    }), "reply");
  }
  assert.equal(requests.length, 7);
  for (const request of requests) {
    assert.equal(request.url, endpoint);
    assert.equal(request.body.model, "chosen-model");
    assert.ok(Array.isArray(request.body.input));
    assert.equal(request.body.messages, undefined);
    assert.equal(request.body.contents, undefined);
    assert.equal(request.options.headers.Authorization, "Bearer test-key");
    assert.equal(request.options.redirect, "error");
    assert.equal(request.options.credentials, "omit");
  }
  for (const model of [undefined, "", "   "]) {
    await context.callAIProvider("openai", "test-key", "prompt", "tweet", { model, apiUrl: endpoint });
  }
  assert.equal(requests.length, 10);
  for (const request of requests.slice(7)) {
    assert.equal(request.url, endpoint);
    assert.equal(request.body.model, "gpt-6.1-sol");
    assert.ok(Array.isArray(request.body.input));
  }
  for (const [provider, expectedModel] of [
    [undefined, "gpt-6.1-sol"], ["", "gpt-6.1-sol"], ["unknown-provider", "gpt-6.1-sol"],
    ["deepseek", "deepseek-chat"], ["gpt-5-nano", "gpt-5-nano"], ["gpt-5.6-terra", "gpt-5.6-terra"]
  ]) {
    await context.callAIProvider(context.normalizeProvider(provider), "test-key", "prompt", "tweet", { apiUrl: endpoint });
    assert.equal(requests.at(-1).body.model, expectedModel);
    assert.equal(requests.at(-1).url, endpoint);
  }
  assert.equal(requests.length, 16);
});

test("direct endpoint overrides are rejected before any credential is sent", async () => {
  let calls = 0;
  const context = vm.createContext({
    URL, console, AbortController, setTimeout, clearTimeout,
    fetch: async () => { calls++; throw Error("unexpected request"); }
  });
  vm.runInContext(engine, context);
  for (const apiUrl of ["https://other.example/v1/responses", endpoint + "?x=1", "http://api.vayne.cc.cd/v1/responses"]) {
    await assert.rejects(context.callAIProvider("openai", "test-key", "prompt", "tweet", { apiUrl }), /URL/);
  }
  assert.equal(calls, 0);
});

test("settings lock the endpoint, preserve models, and discard foreign legacy keys", () => {
  const context = settingsContext();
  const defaults = context.normalizeSettings({});
  assert.equal(defaults.aiModel, "gpt-6.1-sol");
  for (const aiModel of [undefined, "", "   "]) {
    const normalized = context.normalizeSettings({ settingsVersion: defaults.settingsVersion, aiProvider: "openai", aiModel });
    assert.equal(normalized.aiModel, "gpt-6.1-sol");
  }
  for (const aiModel of ["gpt-5.6-terra", "custom-model"]) {
    assert.equal(context.normalizeSettings({ aiModel }).aiModel, aiModel);
  }
  for (const settingsVersion of [1, 3, 4, defaults.settingsVersion]) {
    for (const aiProvider of ["gpt-5-nano", "gpt-5.6-terra"]) {
      for (const selection of [{}, { aiModel: undefined }, { aiModel: "" }, { aiModel: "   " }, { aiModel: "custom-model" }]) {
        const normalized = context.normalizeSettings({ settingsVersion, aiProvider, ...selection });
        assert.equal(normalized.aiProvider, "openai");
        assert.equal(normalized.aiModel, selection.aiModel === "custom-model" ? selection.aiModel : aiProvider);
      }
    }
  }
  for (const aiApiUrl of ["https://old.example/v1/responses", "", undefined]) {
    const migrated = context.normalizeSettings({
      settingsVersion: defaults.settingsVersion,
      aiProvider: "deepseek", aiApiUrl, aiApiKey: "old-key", aiModel: "custom-model"
    });
    assert.equal(migrated.aiApiUrl, endpoint);
    assert.equal(migrated.aiApiKey, "");
    assert.equal(migrated.aiModel, "custom-model");
  }
  const same = context.normalizeSettings({
    settingsVersion: defaults.settingsVersion,
    aiApiUrl: endpoint, aiApiKey: "relay-key", aiModel: "another-model"
  });
  assert.equal(same.aiApiKey, "relay-key");
  assert.equal(same.aiModel, "another-model");
  assert.equal(context.normalizeSettings(same).aiApiKey, "relay-key");
});

test("AI settings expose model and key but no endpoint or protocol field", () => {
  const html = read("src/debug/debug.html");
  const script = read("src/debug/debug.js");
  assert.match(html, /id="aiModel"/);
  assert.match(html, /id="aiApiKey" type="password"/);
  assert.doesNotMatch(html, /id="(?:aiApiUrl|aiEndpoint|aiProtocol|aiProvider)"/);
  assert.doesNotMatch(script, /fields\.aiApiUrl/);
  const manifest = JSON.parse(read("manifest.json"));
  assert.ok(manifest.host_permissions.includes("https://api.vayne.cc.cd/*"));
});

test("callAIProvider requests streaming SSE from the Responses relay and parses completed SSE output", async () => {
  const requests = [];
  const sseBody = [
    "event: response.created",
    'data: {"type":"response.created","sequence_number":0,"response":{"id":"resp_1","object":"response","status":"in_progress","output":[]}}',
    "",
    "event: response.output_text.delta",
    'data: {"type":"response.output_text.delta","sequence_number":1,"delta":"看完心里有底了，"}',
    "",
    "event: response.output_text.delta",
    'data: {"type":"response.output_text.delta","sequence_number":2,"delta":"先不自己吓自己"}',
    "",
    "event: response.output_text.done",
    'data: {"type":"response.output_text.done","sequence_number":3,"text":"看完心里有底了，先不自己吓自己"}',
    "",
    "event: response.completed",
    'data: {"type":"response.completed","sequence_number":4,"response":{"id":"resp_1","object":"response","status":"completed","error":null,"incomplete_details":null,"output":[{"id":"rs_1","type":"reasoning","status":"completed","summary":[]},{"id":"msg_1","type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"看完心里有底了，先不自己吓自己"}]}]}}',
    ""
  ].join("\n");
  const context = vm.createContext({
    URL, console, AbortController, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      requests.push({ url, options, body: JSON.parse(options.body) });
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => name.toLowerCase() === "content-type" ? "text/event-stream; charset=utf-8" : null },
        text: async () => sseBody
      };
    }
  });
  vm.runInContext(engine, context);
  const reply = await context.callAIProvider("openai", "test-key", "prompt", "tweet", {
    model: "gpt-6.2-sol",
    apiUrl: endpoint
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.stream, true);
  assert.equal(reply, "看完心里有底了，先不自己吓自己");
});

test("callAIProvider rejects truncated or failed SSE streams without adopting partial deltas", async () => {
  const truncatedSse = [
    "event: response.created",
    'data: {"type":"response.created","response":{"id":"resp_2","status":"in_progress","output":[]}}',
    "",
    "event: response.output_text.delta",
    'data: {"type":"response.output_text.delta","delta":"半截未完成的回复"}',
    ""
  ].join("\n");
  const failedSse = [
    "event: response.failed",
    'data: {"type":"response.failed","response":{"id":"resp_3","status":"failed","error":{"code":"server_error","message":"upstream failed"},"output":[]}}',
    ""
  ].join("\n");
  let currentBody = truncatedSse;
  const context = vm.createContext({
    URL, console, AbortController, setTimeout, clearTimeout,
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      text: async () => currentBody
    })
  });
  vm.runInContext(engine, context);
  await assert.rejects(
    context.callAIProvider("openai", "test-key", "prompt", "tweet", { model: "gpt-6.2-sol", apiUrl: endpoint }),
    /未完整完成/
  );
  currentBody = failedSse;
  await assert.rejects(
    context.callAIProvider("openai", "test-key", "prompt", "tweet", { model: "gpt-6.2-sol", apiUrl: endpoint }),
    /未完整完成/
  );
});

test("readJsonResponse stops early on chunked SSE response.completed and supports delta fallback and error events", async () => {
  const encoder = new TextEncoder();
  let cancelled = false;
  let readsAfterCompleted = 0;
  const chunks = [
    encoder.encode('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"思路挺清晰，"}\n\n'),
    encoder.encode('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"读起来很顺畅"}\n\n'),
    encoder.encode('event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_stream","status":"completed","output":[]}}\n\n')
  ];
  let idx = 0;
  const context = vm.createContext({
    URL, console, AbortController, setTimeout, clearTimeout, TextDecoder,
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: (name) => name.toLowerCase() === "content-type" ? "text/event-stream" : null },
      body: {
        getReader() {
          return {
            async read() {
              if (idx < chunks.length) return { done: false, value: chunks[idx++] };
              readsAfterCompleted += 1;
              return new Promise(() => {});
            },
            async cancel() { cancelled = true; },
            releaseLock() {}
          };
        }
      },
      text: async () => { throw new Error("should use reader"); }
    })
  });
  vm.runInContext(engine, context);
  const reply = await context.callAIProvider("openai", "test-key", "prompt", "tweet", {
    model: "gpt-6.2-sol",
    apiUrl: endpoint
  });
  assert.equal(reply, "思路挺清晰，读起来很顺畅");
  assert.equal(cancelled, true);
  assert.equal(readsAfterCompleted, 0);

  const errorContext = vm.createContext({
    URL, console, AbortController, setTimeout, clearTimeout,
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      text: async () => 'event: error\ndata: {"type":"error","error":{"message":"upstream error"}}\n\n'
    })
  });
  vm.runInContext(engine, errorContext);
  await assert.rejects(
    errorContext.callAIProvider("openai", "test-key", "prompt", "tweet", { model: "gpt-6.2-sol", apiUrl: endpoint }),
    /未完整完成/
  );
});
