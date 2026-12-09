"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("production defaults to 3.5.2 while installing the isolated 2.0.1 alias", () => {
  const pkg = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(pkg.dependencies?.["ws3-fca"], "3.5.2");
  assert.equal(lock.packages?.[""]?.dependencies?.["ws3-fca"], "3.5.2");
  assert.equal(lock.packages?.["node_modules/ws3-fca"]?.version, "3.5.2");
  assert.equal(pkg.dependencies?.["ws3-fca-legacy"], "npm:ws3-fca@2.0.1");
  assert.equal(lock.packages?.[""]?.dependencies?.["ws3-fca-legacy"], "npm:ws3-fca@2.0.1");
  assert.equal(lock.packages?.["node_modules/ws3-fca-legacy"]?.version, "2.0.1");
});

test("engine registry detects exact installed versions and keeps 3.5.2 as default", () => {
  const registry = read("messengerEngineRegistry.js");
  const runtime = read("index.js");
  assert.match(registry, /"3\.5\.2".*packageName: "ws3-fca"/);
  assert.match(registry, /"2\.0\.1".*packageName: "ws3-fca-legacy"/);
  assert.match(registry, /metadata\.version === spec\.expectedVersion/);
  assert.match(runtime, /let selectedMessengerEngineId = "3\.5\.2"/);
  assert.match(runtime, /loadEngine\("3\.5\.2"\)/);
  assert.match(runtime, /getEngineStatus\(\)/);
});

test("the runtime applies the selected login input adapter and legacy API compatibility wrapper", () => {
  const runtime = read("index.js");
  assert.match(runtime, /selectedMessengerLogin\(\s*buildLoginInput\(selectedMessengerEngineId, loginInput\)/);
  assert.match(runtime, /selectedMessengerEngineId === "2\.0\.1"\) api = createWs3FcaLegacyApiAdapter\(api\)/);
  assert.match(runtime, /proxy:\s*getMessengerProxyUrl\(\)/);
  assert.match(runtime, /verifyMessengerProxy\(\)/);
  assert.match(runtime, /Saved FCA engine unavailable; defaulting to ws3-fca@3\.5\.2/);
});

test("the 3.5.2-only patch preserves MQTT proxy routing and fail-closed behavior", () => {
  const patch = read("scripts/patch-ws3-fca.js");
  assert.match(patch, /ws3-fca@3\.5\.2/);
  assert.match(patch, /ECLIPSE_WS3_FCA_MQTT_ROOT_PROXY_AGENT_V1/);
  assert.match(patch, /instrumentAgent\(new HttpsProxyAgent\(ctx\.globalOptions\.proxy\)\)/);
  assert.match(patch, /Messenger MQTT proxy is required; refusing direct WebSocket transport/);
  assert.match(patch, /did not match the verified fb_dtsg extraction line/);
});

test("the current send adapter preserves the verified 3.5.2 Promise contract", () => {
  const routing = read("messengerSendRouting.js");
  assert.match(routing, /ws3-fca 3\.5\.2 send API did not return a Promise/);
  assert.match(routing, /Promise\.resolve\(result\)/);
  assert.match(read("docs/ws3-fca-3.5.2-compatibility.md"), /Standard `sendMessage` is called with/);
});

test("legacy package probe remains isolated, static-only, and cannot start a Messenger session", () => {
  const probe = read("tools/ws3-fca-legacy-probe/probe.js");
  const workflow = read(".github/workflows/ws3-fca-legacy-probe.yml");
  assert.match(workflow, /ws3-fca@2\.0\.1/);
  assert.match(workflow, /--ignore-scripts/);
  assert.match(workflow, /\.install\/package/);
  assert.match(probe, /Static-only inspection/);
  assert.match(probe, /new vm\.Script\(source/);
  assert.match(probe, /functionSignatures:\s*\[\]/);
  assert.match(probe, /signaturePattern/);
  assert.doesNotMatch(probe, /require\s*\(\s*["']ws3-fca["']\s*\)/);
  assert.doesNotMatch(probe, /\.login\s*\(/);
  assert.match(probe, /networkOpened:\s*false/);
});
