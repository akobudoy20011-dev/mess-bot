"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const index = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");

test("listener staleness recovery remains opt-in to avoid restarting quiet healthy groups", () => {
  assert.match(index, /const WATCHDOG_LISTENER_STALE_ENABLED =\s*\/\^\(1\|true\|yes\|on\)\$\/i\.test\(/);
  assert.match(index, /process\.env\.ECLIPSE_WATCHDOG_LISTENER_STALE_ENABLED/);
  assert.match(index, /watchdogMessengerConnected\s*\?\s*now\s*-\s*watchdogLastListenerActivityAt\s*:\s*0/);
});

test("Messenger outage watchdog caps its failure counter and announces the degraded state once", () => {
  assert.match(index, /watchdogConsecutiveFailures = Math\.min\([\s\S]{0,120}WATCHDOG_FAILURE_LIMIT/);
  assert.match(index, /else if \(!watchdogMessengerUnavailableAnnounced\)/);
  assert.match(index, /watchdogMessengerUnavailableAnnounced = true/);
  assert.match(index, /watchdogMessengerUnavailableAnnounced = false/);
  assert.match(index, /Messenger remains unavailable; keeping the dashboard online/);
});

test("array-wrapped ws3-fca listener errors are normalized before classification", () => {
  const policy = require("../messengerRecoveryPolicy");
  assert.ok(index.includes("depth > 5"));
  assert.ok(index.includes("Array.isArray(value)"));
  assert.ok(index.includes("visit(item, depth + 1)"));
  assert.ok(index.includes("normalizedListenerError = getFacebookLoginErrorMessage(listenError)"));
  assert.ok(index.includes("classifyListenerError(listenError)"));
  assert.deepEqual(policy.classifyListenerError("MQTT error 1675004"), {
    authRejected: false,
    rateLimited: true,
    temporaryBlocked: false,
  });
});

test("known Messenger process-level auth failures use listener recovery", () => {
  assert.match(index, /function handleRecoverableMessengerProcessFailure/);
  assert.match(index, /const \{ authRejected, temporaryBlocked \} = classifyListenerError\(reason\)/);
  assert.match(index, /activeMqttListenerCallback\(reason, null\)/);
  assert.match(index, /process\.on\("unhandledRejection"/);
});

test("transient listener errors use escalating rate-limit backoff", () => {
  const policy = require("../messengerRecoveryPolicy");
  assert.equal(policy.getListenerRecoveryDelayMs({ rateLimited: true, failureCount: 1 }), 120_000);
  assert.equal(policy.getListenerRecoveryDelayMs({ rateLimited: true, failureCount: 2 }), 240_000);
  assert.equal(policy.getListenerRecoveryDelayMs({ rateLimited: true, failureCount: 3 }), 480_000);
  assert.equal(policy.getListenerRecoveryDelayMs({ rateLimited: true, failureCount: 4 }), 900_000);
  assert.equal(policy.getListenerRecoveryDelayMs({ rateLimited: true, failureCount: 50 }), 900_000);
  assert.equal(policy.getListenerRecoveryDelayMs({ rateLimited: false, failureCount: 50 }), 30_000);
  assert.match(index, /retrying the saved session in 30 seconds/i);
  assert.match(index, /rateLimitFailureCount\+\+/);
  assert.match(index, /rateLimitFailureCount = 0/);
});
test("listener auth rejection permits one delayed saved-session revalidation, then fails closed", () => {
  const start = index.indexOf("if (authRejected) {");
  const end = index.indexOf("// Recover a dead listener", start);
  const rejectionBlock = index.slice(start, end);
  assert.ok(start >= 0 && end > start, "auth rejection handler should exist");
  assert.match(rejectionBlock, /authRejectionRetryUsed/);
  assert.match(rejectionBlock, /const retryDelayMs = 30_000/);
  assert.match(rejectionBlock, /attemptLogin\(\)/);
  assert.match(rejectionBlock, /activeListenerGeneration <= 0/);
  assert.match(index, /Saved-session revalidation was rejected\. Automatic retries are paused/);
  assert.match(index, /authRejectionRetryUsed = false/);
});

test("stale listener generations cannot process events or attach duplicate listeners", () => {
  assert.match(index, /thisGeneration !== activeListenerGeneration/);
  assert.match(index, /listenerStartedApis\.has\(rawApiForListener\)/);
  assert.equal((index.match(/\bapi\.listenMqtt\s*\(/g) || []).length, 1);
});


test("dashboard disconnect stops only the active MQTT listener and preserves shared services", () => {
  const helperStart = index.indexOf("function detachActiveMessengerListener()");
  const helperEnd = index.indexOf("\nconst MAX_LOGIN_BACKOFF_MS", helperStart);
  const helper = index.slice(helperStart, helperEnd);
  assert.ok(helperStart >= 0 && helperEnd > helperStart, "listener detach helper should exist");
  assert.match(helper, /const stopHandle = activeMqttStopHandle/);
  assert.match(helper, /stopHandle\(\)/);
  assert.match(helper, /api\.stopListenMqtt\(\)/);
  assert.match(helper, /activeListenerGeneration = 0/);
  assert.match(helper, /activeMqttListenerCallback = null/);
  assert.match(helper, /stopMqttActivityWatchdog\(\)/);
  assert.match(helper, /clearTimeout\(loginRetryTimer\)/);
  assert.match(helper, /clearTimeout\(proxyGateRetryTimer\)/);
  assert.match(helper, /proxyGatePending = false/);
  assert.match(helper, /loginInProgress = false/);
  assert.match(helper, /listenerStartedApis\.delete\(rawApi\)/);
  assert.match(index, /function attemptLogin\(\) \{[\s\S]{0,220}if \(dashboardBotPaused\)/);
  assert.doesNotMatch(helper, /logout|process\.exit|server\.close|pool\.end/i);

  const routeStart = index.indexOf('app.post(\n  "/api/dashboard/disconnect"');
  const routeEnd = index.indexOf('app.post(\n  "/api/dashboard/banat/disable-all"', routeStart);
  const route = index.slice(routeStart, routeEnd);
  assert.ok(routeStart >= 0 && routeEnd > routeStart, "dashboard disconnect route should exist");
  assert.match(route, /setPlatformRuntimeEnabled\("messenger", false, "dashboard-disconnect"\)/);
  assert.match(route, /messenger_runtime_stopped/);
  assert.match(route, /Discord and the dashboard remain online/);
  assert.match(index, /async function stopMessengerRuntime\(\)[\s\S]{0,900}scope\.disposeAll\(\)/);
  const runtimeStart = index.indexOf("async function startMessengerRuntime()");
  const sessionStart = index.indexOf("await initializeMessengerSession()", runtimeStart);
  assert.ok(runtimeStart >= 0 && sessionStart > runtimeStart, "Messenger session must start inside its supervised runtime");
});

test("login callback and invocation failures share the same bounded backoff policy", () => {
  assert.equal(
    (index.match(/getLoginRetryDelayMs\(loginAttempt, MAX_LOGIN_BACKOFF_MS\)/g) || []).length,
    2
  );
  assert.doesNotMatch(index, /Math\.min\(\s*2 \*\* loginAttempt \* 1000/);
});

test("login rate-limit failures use the longer escalating cooldown in both failure paths", () => {
  const classification = "const { rateLimited: loginRateLimited } = classifyListenerError(dashboardLoginError);";
  const cooldown = "getListenerRecoveryDelayMs({ rateLimited: true, failureCount: rateLimitFailureCount })";
  assert.equal(index.split(classification).length - 1, 2);
  assert.equal(index.split(cooldown).length - 1, 2);
  assert.ok(index.includes("rateLimitFailureCount = 0;"));
});
