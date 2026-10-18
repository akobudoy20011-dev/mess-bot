"use strict";

// These are offline compatibility contract checks. They intentionally do not
// log in to Facebook, use cookies, or send messages.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.join(__dirname, "..");
const indexSource = fs.readFileSync(path.join(root, "index.js"), "utf8");
const pkg = require("ws3-fca");

test("ws3-fca exposes the login function used by this bot", () => {
  assert.equal(typeof pkg.login, "function");
});

test("bot uses the callback-style login contract and expected options", () => {
  assert.match(indexSource, /const\s+\{\s*login\s*\}\s*=\s*require\(["']ws3-fca["']\)/);
  assert.match(indexSource, /const\s+loginResult\s*=\s*login\s*\(/);
  assert.match(indexSource, /online:\s*true/);
  assert.match(indexSource, /updatePresence:\s*true/);
  assert.match(indexSource, /selfListen:\s*true/);
  assert.match(indexSource, /randomUserAgent:\s*false/);
  assert.match(indexSource, /async\s*\(\s*loginError\s*,\s*api\s*\)\s*=>/);
});

test("bot starts one guarded MQTT listener and handles listener errors without competing login", () => {
  const listenerCalls = indexSource.match(/\.listenMqtt\s*\(/g) || [];
  assert.equal(listenerCalls.length, 1, "expected exactly one active listenMqtt call site");
  assert.match(indexSource, /api\.listenMqtt\s*\(/);
  assert.match(indexSource, /if\s*\(listenError\)\s*\{/);
  assert.match(indexSource, /ws3-fca owns its reconnect\/relogin/);
  assert.match(indexSource, /will not start a second login loop/i);
  assert.match(indexSource, /thisGeneration !== activeListenerGeneration/);
});

test("listener shutdown is guarded because the API may not expose stopListenMqtt", () => {
  assert.match(indexSource, /typeof activeMessengerApi\.stopListenMqtt === "function"/);
  assert.match(indexSource, /activeMessengerApi\.stopListenMqtt\(\)/);
});

test("authentication rejection is handled separately from transient listener errors", () => {
  assert.match(indexSource, /if\s*\(loginError\s*\|\|\s*!api\)\s*\{/);
  assert.match(indexSource, /getFacebookLoginErrorMessage\s*\(/);
  assert.match(indexSource, /No usable Facebook session is available/);
  assert.match(indexSource, /ws3-fca reported a listener error/);
  assert.match(indexSource, /ws3-fca owns listener\/session recovery/);
  assert.doesNotMatch(indexSource, /if\s*\(listenError\)\s*\{[\s\S]{0,1200}watchdogSetMessengerConnected\(false\)/);
});

test("stale login generations cannot attach another listener", () => {
  assert.match(indexSource, /thisGeneration !== listenerGeneration/);
  assert.match(indexSource, /listenerStartedApis/);
  assert.match(indexSource, /activeListenerGeneration/);
});
