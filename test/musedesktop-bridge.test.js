import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../musedesktop-bridge.js", import.meta.url), "utf8");

function harness(fetchImpl = async () => new Response("{}", { status: 200 })) {
  const data = new Map();
  const listeners = {};
  const calls = [];
  const chrome = {
    storage: {
      local: {
        async get(keys) {
          return Object.fromEntries(keys.filter((key) => data.has(key)).map((key) => [key, data.get(key)]));
        },
        async set(values) {
          for (const [key, value] of Object.entries(values)) data.set(key, value);
        },
        async remove(keys) {
          for (const key of keys) data.delete(key);
        }
      },
      onChanged: { addListener() {} }
    },
    runtime: {
      onMessage: { addListener(fn) { listeners.message = fn; } },
      onConnect: { addListener() {} },
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} }
    },
    contextMenus: { onClicked: { addListener() {} }, create() {} },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    tabs: {}
  };
  const context = {
    chrome,
    fetch: async (url, options) => {
      calls.push({ url: String(url), options });
      return fetchImpl(url, options);
    },
    AbortSignal,
    URL,
    console,
    setTimeout: () => 1,
    clearTimeout() {},
    Promise,
    Map,
    Number,
    String,
    Math,
    Error,
    Object,
    Array,
    RegExp
  };
  vm.runInNewContext(source, context, { filename: "musedesktop-bridge.js" });
  function send(message) {
    return new Promise((resolve, reject) => {
      const keepAlive = listeners.message(message, {}, (result) => resolve(result));
      if (keepAlive !== true) reject(new Error("message handler did not keep the channel open"));
    });
  }
  return { data, calls, send };
}

test("automatic connection requests a local token and resets the queue cursor", async () => {
  const h = harness(async () => Response.json({ ok: true, token: "a".repeat(64) }));
  const result = await h.send({ type: "musedesktop.connect" });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { connected: true, paired: true });
  assert.equal(h.data.get("musedesktop.token"), "a".repeat(64));
  assert.equal(h.data.get("musedesktop.cursor"), 0);
  assert.equal(h.data.get("musedesktop.epoch"), null);
  assert.equal(h.calls[0].url, "http://127.0.0.1:8766/pair/auto");
  assert.equal(h.calls[0].options.method, "POST");
  assert.equal(h.calls[0].options.credentials, undefined);
});

test("automatic connection rejects a malformed token from the desktop", async () => {
  const h = harness(async () => Response.json({ ok: true, token: "short" }));
  const result = await h.send({ type: "musedesktop.connect" });
  assert.match(result.error, /invalid automatic connection token/);
  assert.equal(h.data.has("musedesktop.token"), false);
});

test("disconnect revokes the desktop token and clears all local queue state", async () => {
  const h = harness(async () => Response.json({ ok: true, paired: false }));
  for (const [key, value] of Object.entries({
    "musedesktop.token": "a".repeat(48),
    "musedesktop.cursor": 12,
    "musedesktop.epoch": "epoch-1",
    "musedesktop.tab": 44,
    "musedesktop.pending": { id: 13, queueEpoch: "epoch-1" }
  })) h.data.set(key, value);

  const result = await h.send({ type: "musedesktop.disconnect" });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { connected: false });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, "http://127.0.0.1:8766/muse/disconnect");
  assert.equal(h.calls[0].options.method, "POST");
  for (const key of [
    "musedesktop.token",
    "musedesktop.cursor",
    "musedesktop.epoch",
    "musedesktop.tab",
    "musedesktop.pending"
  ]) assert.equal(h.data.has(key), false, key);
  assert.equal(h.data.get("musedesktop.disabled"), true);
});

test("status never reports connected when the desktop rejects the saved token", async () => {
  const h = harness(async () => Response.json({ error: "auth_required" }, { status: 401 }));
  h.data.set("musedesktop.token", "a".repeat(48));
  const result = await h.send({ type: "musedesktop.status" });
  assert.equal(result.connected, false);
  assert.equal(result.paired, true);
  assert.match(result.error, /auth_required/);
});
