"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const patchScript = fs.readFileSync(path.join(root, "scripts", "patch-ws3-fca.js"), "utf8");

test("ws3-fca postinstall validates the pinned public API and guards the fb_dtsg extraction seam", () => {
  assert.match(patchScript, /packageJson\.version !== "3\.5\.2"/);
  assert.match(patchScript, /typeof client\.login !== "function"/);
  assert.match(patchScript, /require\(packageRoot\)/);
  assert.match(patchScript, /ECLIPSE_WS3_FCA_MISSING_DTSG_DIAGNOSTICS_V3/);
  assert.match(patchScript, /ECLIPSE_WS3_FCA_MISSING_DTSG_DIAGNOSTICS_V2/);
  assert.match(patchScript, /legacyGuardedBlock/);
  assert.match(patchScript, /ECLIPSE_WS3_FCA_LOGIN_REQUIRED/);
  assert.match(patchScript, /responseKind: responseKind/);
  assert.match(patchScript, /Existing guarded fb_dtsg patch could not be safely upgraded/);
  assert.match(patchScript, /buildAPI\.js/);
  assert.match(patchScript, /did not match the verified fb_dtsg extraction line/);
  assert.match(patchScript, /writeFileSync\(buildApiPath/);
  assert.match(patchScript, /ECLIPSE_WS3_FCA_COOKIE_AWARE_PROXY_V1/);
  assert.match(patchScript, /instrumentAgent\(new HttpsProxyCookieAgent/);
  assert.match(patchScript, /instrumentAgent\(new HttpsProxyAgent/);
  assert.match(patchScript, /cached HTTP proxy agent with bandwidth accounting/);
  assert.match(patchScript, /cached MQTT proxy agent with bandwidth accounting/);
  assert.match(patchScript, /createCookieAgent\(HttpsProxyAgent\)/);
  assert.match(patchScript, /ECLIPSE_WS3_FCA_MQTT_ROOT_PROXY_AGENT_V1/);
  assert.match(patchScript, /ECLIPSE_WS3_FCA_THREAD_INFO_RESPONSE_GUARD_V1/);
  assert.match(patchScript, /ECLIPSE_WS3_FCA_INVALID_THREAD_RESPONSE/);
  assert.match(patchScript, /formatThreadGraphQLResponse/);
  assert.match(patchScript, /new HttpsProxyAgent\(ctx\.globalOptions\.proxy\)/);
  assert.match(patchScript, /Messenger MQTT proxy is required; refusing direct WebSocket transport/);
  assert.match(patchScript, /ECLIPSE_MESSENGER_PROXY_MODE !== "direct"/);
  assert.match(patchScript, /legacyMqttSetup/);
  assert.match(patchScript, /Upgraded cached MQTT transport with a fail-closed proxy guard/);
  assert.match(patchScript, /responseKind:/);
  assert.match(patchScript, /twoFactorFormMarker:/);
  assert.match(patchScript, /checkpointPathMarker:/);
  assert.match(patchScript, /authenticatedHomeMarker:/);
  assert.match(patchScript, /dtsgDataKeys:/);
  assert.match(patchScript, /dtsgDataHasToken:/);
  assert.match(patchScript, /dtsgDataTokenType:/);
  assert.match(patchScript, /dtsgDataKeyCount:/);
  assert.match(patchScript, /htmlGenericTokenMarker:/);
  assert.match(patchScript, /netDataRequireEntryCount:/);
  assert.match(patchScript, /dtsgRequireEntryCount:/);
  assert.match(patchScript, /netDataKeys:/);
  assert.doesNotMatch(patchScript, /console\.(?:log|error)\([^\n]*responseHtml/); 
  assert.doesNotMatch(patchScript, /patchDirectory|patchSource/);
});

test("package manifest pins the audited ws3-fca release", () => {
  const pkg = require(path.join(root, "package.json"));
  assert.equal(pkg.dependencies["ws3-fca"], "3.5.2");
  assert.equal(pkg.dependencies["ws3-fca-legacy"], "npm:ws3-fca@2.0.1");
  assert.equal(pkg.scripts.postinstall, "node scripts/patch-ws3-fca.js && node scripts/patch-ws3-fca-2.0.1.js");
});

test("Messenger login is blocked when the persistent proxy bandwidth meter is unavailable or capped", () => {
  const indexSource = fs.readFileSync(path.join(root, "index.js"), "utf8");
  assert.match(indexSource, /messengerProxyUsage\.initialize\(db/);
  assert.match(indexSource, /messengerProxyUsage\.isAllowed\(\)/);
  assert.match(indexSource, /proxy bandwidth safety guard/);
  assert.match(indexSource, /\/api\/dashboard\/messenger-proxy\/usage/);
});

test("login diagnostic allowlist forwards safe fb_dtsg shape metadata without token values", () => {
  const indexSource = fs.readFileSync(path.join(root, "index.js"), "utf8");
  assert.match(indexSource, /function isWs3FcaLoginRequired/);
  assert.match(indexSource, /error retrieving user\\s\*id\|facebook blocked the login\|not logged in/i);
  assert.match(indexSource, /handleLoginRequiredResponse/);
  assert.match(indexSource, /trying the separately configured FB_COOKIES session once/i);
  assert.match(indexSource, /failure_kind: "facebook_login_required"/);
  const start = indexSource.indexOf("function getSafeLoginParserDiagnostics");
  const end = indexSource.indexOf("\nfunction ", start + 10);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const serializer = indexSource.slice(start, end);
  for (const field of [
    "dtsgDataType",
    "dtsgDataKeyCount",
    "dtsgDataHasToken",
    "dtsgDataTokenType",
    "dtsgDataTokenLength",
    "htmlDtsgInitialDataMarker",
    "htmlGenericTokenMarker",
    "netDataRequireEntryCount",
    "dtsgRequireEntryCount",
  ]) {
    assert.match(serializer, new RegExp(field + ":"));
  }
  assert.doesNotMatch(serializer, /source\\.dtsgData\\.token|source\\.token/);
});
