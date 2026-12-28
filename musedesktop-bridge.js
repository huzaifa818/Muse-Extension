const BASE = "http://127.0.0.1:8766";
const TOKEN = "musedesktop.token";
const CURSOR = "musedesktop.cursor";
const EPOCH = "musedesktop.epoch";
const TAB = "musedesktop.tab";
const PENDING = "musedesktop.pending";
const DISABLED = "musedesktop.disabled";
const ALARM = "musedesktop.poll";
const POLL_MS = 1200;
let timer = null;
let running = false;
let sessionGeneration = 0;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const getState = () => chrome.storage.local.get([TOKEN, CURSOR, EPOCH, TAB, PENDING, DISABLED]);
const messageError = (error) => String(error?.message || error || "Connection failed").slice(0, 400);

const NATIVE_HOST = "com.musedesktop.bridge"; let nativePort = null; let nativeSeq = 0; const nativePending = new Map(); function nativeRequest(path, options, token) {   return new Promise((resolve) => {     try {       if (!nativePort) {         nativePort = chrome.runtime.connectNative(NATIVE_HOST);         nativePort.onMessage.addListener((message) => {           const done = nativePending.get(message?.id);           if (done) { nativePending.delete(message.id); done(message); }         });         nativePort.onDisconnect.addListener(() => {           const error = chrome.runtime.lastError?.message || "native host disconnected";           nativePort = null;           for (const done of nativePending.values()) done({ status: 0, body: { error } });           nativePending.clear();         });       }       const id = ++nativeSeq;       nativePending.set(id, resolve);       nativePort.postMessage({ id, method: options.method || "GET", path, body: options.body ?? null, token });       setTimeout(() => {         if (nativePending.delete(id)) resolve({ status: 0, body: { error: "native host timeout" } });       }, options.timeoutMs || 10000);     } catch (error) {       resolve({ status: 0, body: { error: messageError(error) } });     }   }); } async function request(path, options = {}, token = null) {   const native = await nativeRequest(path, options, token);   if (native.status) {     if (native.status >= 200 && native.status < 300) return native.body || {};     throw new Error(native.body?.message || native.body?.error || "MuseDesktop HTTP " + native.status);   }
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = "Bearer " + token;
  if (options.body != null) headers["Content-Type"] = "application/json";
  const response = await fetch(BASE + path, {
    method: options.method || "GET",
    headers,
    body: options.body == null ? undefined : JSON.stringify(options.body),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(options.timeoutMs || 10000)
  });
  let body = {};
  try { body = await response.json(); } catch {}
  if (!response.ok) throw new Error(body.message || body.error || "MuseDesktop HTTP " + response.status);
  return body;
}

async function autoConnect(force = false) {
  const state = await getState();
  if (state[TOKEN]) return { connected: true, paired: true };
  if (state[DISABLED] && !force) return { connected: false, paired: false, disabled: true };
  if (force) await chrome.storage.local.remove([DISABLED]);
  const result = await request("/pair/auto", { method: "POST", body: {} });
  if (result.ok !== true || typeof result.token !== "string" || result.token.length !== 64)
    throw new Error("MuseDesktop returned an invalid automatic connection token.");
  await chrome.storage.local.set({
    [TOKEN]: result.token, [CURSOR]: 0, [EPOCH]: null, [TAB]: null, [PENDING]: null
  });
  sessionGeneration++;
  schedule(50);
  return { connected: true, paired: true };
}

async function disconnect() {
  // Invalidate any in-flight poll before revoking the token. This prevents a
  // queued second task from being delivered after the user disconnects.
  sessionGeneration++;
  const state = await getState();
  if (state[TOKEN]) {
    try { await request("/muse/disconnect", { method: "POST", body: {} }, state[TOKEN]); } catch {}
  }
  await chrome.storage.local.remove([TOKEN, CURSOR, EPOCH, TAB, PENDING]);
  await chrome.storage.local.set({ [DISABLED]: true });
  return { connected: false };
}

async function museTab() {
  const state = await getState();
  if (Number.isInteger(state[TAB])) {
    try {
      const tab = await chrome.tabs.get(state[TAB]);
      if (tab?.url && /^https:\/\/(muse\.ai|production\.museai\.com)\//.test(tab.url)) {
        await chrome.tabs.update(tab.id, { muted: true });
        return tab;
      }
    } catch {}
  }
  // A dedicated background tab uses the browser's existing Muse session without
  // disturbing a chat the user already has open.
  const tab = await chrome.tabs.create({ url: "https://muse.ai/", active: false });
  if (!Number.isInteger(tab.id)) throw new Error("Could not open the Muse tab.");
  await chrome.tabs.update(tab.id, { muted: true });
  await chrome.storage.local.set({ [TAB]: tab.id });
  return tab;
}

async function pageMessage(tabId, type, data = {}) {
  let lastError;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        files: ["musedesktop-page.js"]
      });
      const reply = await chrome.tabs.sendMessage(tabId, { type, ...data });
      if (!reply?.ok) throw new Error(reply?.error || "Muse page did not respond.");
      return reply;
    } catch (error) {
      lastError = error;
      const text = messageError(error);
      if (/signed out|sign in|log in|multiple|could not be identified/i.test(text)) {
        await chrome.tabs.update(tabId, { active: true });
        throw error;
      }
      await pause(500);
    }
  }
  const finalMessage = messageError(lastError);
  if (/chat input|composer|signed out|sign in|log in/i.test(finalMessage)) {
    await chrome.tabs.update(tabId, { active: true }).catch(() => {});
  }
  throw new Error("Muse page did not become ready: " + finalMessage);
}

async function deliver(job, token) {
  if (!job || !Number.isSafeInteger(job.id) || job.id < 1 || job.kind !== "chat")
    throw new Error("Unsupported or invalid MuseDesktop task.");
  const tab = await museTab();
  const reply = await pageMessage(tab.id, "musedesktop.run", {
    request: { id: job.id, text: String(job.text || ""), image: typeof job.image === "string" ? job.image : null }
  });
  return String(reply.text || "");
}

async function postReply(jobId, text, token) {
  const result = await request("/muse/reply", {
    method: "POST", body: { id: jobId, text: String(text || "") }
  }, token);
  if (result.ok !== true) throw new Error("MuseDesktop request is no longer waiting for a reply.");
}

function schedule(delay = POLL_MS) {
  if (timer != null) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void poll(); }, delay);
}

async function poll() {
  if (running) return;
  running = true;
  const generation = sessionGeneration;
  try {
    const state = await getState();
    if (generation !== sessionGeneration) return;
    const token = state[TOKEN];
    if (!token) {
      try { await autoConnect(); }
      catch (error) { console.debug("MuseDesktop is not available yet:", messageError(error)); }
      return;
    }
    const cursor = Number.isSafeInteger(state[CURSOR]) ? state[CURSOR] : 0;
    const queue = await request("/muse/queue?since=" + cursor, {}, token);
    if (generation !== sessionGeneration) return;
    if (typeof queue.queueEpoch !== "string") throw new Error("Invalid desktop queue response.");

    let nextCursor = cursor;
    if (state[EPOCH] && state[EPOCH] !== queue.queueEpoch) {
      const pending = state[PENDING];
      if (pending?.id) await postReply(pending.id,
        "MuseDesktop restarted before this request completed. It was not sent again to avoid duplicate actions. Please ask once more.", token).catch(() => {});
      nextCursor = Math.max(0, Number(queue.oldestId || 1) - 1);
      await chrome.storage.local.set({ [CURSOR]: nextCursor, [PENDING]: null, [EPOCH]: queue.queueEpoch });
    } else if (!state[EPOCH]) {
      await chrome.storage.local.set({ [EPOCH]: queue.queueEpoch });
    }

    if (queue.truncated === true) nextCursor = Math.max(nextCursor, Number(queue.oldestId || 1) - 1);

    const pending = (await getState())[PENDING];
    if (pending?.id && pending.queueEpoch === queue.queueEpoch) {
      await postReply(pending.id,
        "The browser connection restarted while this request was in progress. It was not resubmitted, to avoid duplicate actions. Please ask again.", token).catch(() => {});
      nextCursor = Math.max(nextCursor, pending.id);
      await chrome.storage.local.set({ [CURSOR]: nextCursor, [PENDING]: null });
    }

    const jobs = Array.isArray(queue.messages) ? queue.messages : [];
    for (const job of jobs) {
      if (generation !== sessionGeneration) return;
      if (job.id <= nextCursor) continue;
      await chrome.storage.local.set({ [PENDING]: { id: job.id, queueEpoch: queue.queueEpoch } });
      let text;
      try { text = await deliver(job, token); }
      catch (error) { text = "Muse extension: " + messageError(error); }
      if (generation !== sessionGeneration) return;
      await postReply(job.id, text, token);
      nextCursor = job.id;
      await chrome.storage.local.set({ [CURSOR]: nextCursor, [PENDING]: null });
    }
  } catch (error) {
    // A stale local token is replaced by the extension-origin handshake.
    if (/auth_required/.test(messageError(error))) {
      await chrome.storage.local.remove([TOKEN, CURSOR, EPOCH, TAB, PENDING]);
    }
    console.warn("MuseDesktop:", messageError(error));
  } finally {
    running = false;
    schedule();
  }
}

async function status() {
  const state = await getState();
  if (!state[TOKEN]) return { connected: false, paired: false };
  try {
    const result = await request("/muse/status", {}, state[TOKEN]);
    return { connected: result.connectionState === "connected", paired: true };
  } catch (error) {
    return { connected: false, paired: true, error: messageError(error) };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "musedesktop.connect") {
    autoConnect(true).then(sendResponse, (e) => sendResponse({ error: messageError(e) }));
    return true;
  }
  if (message?.type === "musedesktop.disconnect") {
    disconnect().then(sendResponse, (e) => sendResponse({ error: messageError(e) }));
    return true;
  }
  if (message?.type === "musedesktop.status") {
    status().then(sendResponse, (e) => sendResponse({ connected: false, error: messageError(e) }));
    return true;
  }
  return false;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "musedesktop-page") return;
  port.onMessage.addListener(() => schedule(50));
});

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === "musedesktop-connect")
    chrome.runtime.openOptionsPage();
});
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create(
    {
      id: "musedesktop-connect",
      title: "Connect MuseDesktop",
      contexts: ["action"]
    },
    () => void chrome.runtime.lastError
  );
  chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  schedule(500);
});
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  schedule(500);
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) schedule(100);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[TOKEN]) schedule(100);
});
void getState().then(() => {
  chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  schedule(500);
});
