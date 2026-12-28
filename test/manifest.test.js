import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";

const manifest = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));

function extensionId(publicKey) {
  const digest = createHash("sha256").update(Buffer.from(publicKey, "base64")).digest().subarray(0, 16);
  return [...digest].map((byte) =>
    String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))
  ).join("");
}

test("manifest key resolves to the exact Chrome extension ID allowed by MuseDesktop", () => {
  assert.equal(extensionId(manifest.key), "jnakhhjmpmoohbjgfccbccfoifnmbdjd");
});

test("Manifest V3 connector assets and worker entry point exist", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background.service_worker, "service-worker.js");
  for (const file of [
    manifest.background.service_worker,
    manifest.options_page,
    "musedesktop-bridge.js",
    "musedesktop-page.js",
    "musedesktop-connect.js",
    "musedesktop-connect.css"
  ]) {
    assert.ok(fs.existsSync(new URL("../" + file, import.meta.url)), "missing " + file);
  }
});

test("MuseDesktop bridge is loopback-only and refuses redirects", () => {
  const bridge = fs.readFileSync(new URL("../musedesktop-bridge.js", import.meta.url), "utf8");
  assert.match(bridge, /http:\/\/127\.0\.0\.1:8766/);
  assert.match(bridge, /redirect:\s*["']error["']/);
  assert.match(bridge, /AbortSignal\.timeout/);
  assert.match(bridge, /muse\/disconnect/);
});

test("connection page shows automatic connection state without pairing controls", () => {
  const page = fs.readFileSync(new URL("../musedesktop-connect.js", import.meta.url), "utf8");
  assert.match(page, /void refreshStatus\(\)/);
  assert.doesNotMatch(page, /six-digit|pairing code|id="code"/i);
});

test("MuseDesktop auto-connect endpoint uses the installed extension origin", () => {
  const bridge = fs.readFileSync(new URL("../musedesktop-bridge.js", import.meta.url), "utf8");
  const page = fs.readFileSync(new URL("../musedesktop-connect.html", import.meta.url), "utf8");
  assert.match(bridge, /\/pair\/auto/);
  assert.match(bridge, /sessionGeneration\+\+/);
  assert.doesNotMatch(bridge, /\/pair\/confirm/);
  assert.doesNotMatch(page, /six-digit|pairing code|id="code"/i);
});
