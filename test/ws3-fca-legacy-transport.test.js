"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { PATCH_MARKER, patchUtilsSource, patchMqttSource, patchStopListenMqttSource, patchChangeAvatarSource } = require("../ws3FcaLegacyTransport");

const utilsFixture = `"use strict";
let request = require("request").defaults({ jar: true });
function cleanGet(url, callback) { request.get(url, { timeout: 60000 }, callback); }
function get(url, op, callback) { request.get(url, op, callback); }
function post(url, op, callback) { request.post(url, op, callback); }
function postFormData(url, op, callback) { request.post(url, op, callback); }
`;
const mqttFixture = `"use strict";
var utils = require("../utils");
var HttpsProxyAgent = require("https-proxy-agent");
function listenMqtt(defaultFuncs, api, ctx, globalCallback) {
        if (utils.getType(resData) != "Array") return;
}
  getSeqID = function getSeqID() {
    const generation = ctx.__eclipseMqttGeneration || 0;
  }
  return async (callback) => {
  ctx.__eclipseMqttStopRequested = false;
};
if (typeof ctx.globalOptions.proxy != "undefined") {
  var agent = new HttpsProxyAgent(ctx.globalOptions.proxy);
  options.wsOptions.agent = agent;
}
  var mqttClient = ctx.mqttClient;
  function stopListening() {
    if (mqttClient) {
      mqttClient.end(false, function(...data) {
        ctx.mqttClient = null;
        mqttClient = null;
      });
    }
  }
  mqttClient.on('error', function(err) {
    stopListening();
  });
  mqttClient.on('connect', () => {
    topics.forEach(topicsub => mqttClient.subscribe(topicsub));
    const rTimeout = setTimeout(() => {
      mqttClient.end();
      listenMqtt(defaultFuncs, api, ctx, globalCallback);
    }, 3000);
    ctx.tmsWait = () => {
      clearTimeout(rTimeout);
      delete ctx.tmsWait;
    };
  });
  mqttClient.on('message', (topic, message, _packet) => {});
  mqttClient.on('close', () => {});
  mqttClient.on('disconnect', () => {});
}
`;
const avatarFixture = `"use strict";
var utils = require("../utils");
module.exports = function(defaultFuncs, api, ctx) {
  return function changeAvt(link) {
    var Fetch = require('axios')
    Fetch.get(link, { responseType: "stream" }).then(data => data);
  };
};
`;

test("legacy shared request transport instruments every emitted socket and is idempotent", () => {
  const patched = patchUtilsSource(utilsFixture);
  assert.equal((patched.match(/eclipseProxyUsage\.trackRequest\(request\./g) || []).length, 4);
  assert.match(patched, new RegExp(PATCH_MARKER));
  assert.equal(patchUtilsSource(patched), patched);
});

test("legacy MQTT proxy agent is instrumented and patch is idempotent", () => {
  const patched = patchMqttSource(mqttFixture);
  assert.match(patched, /instrumentAgent\(new HttpsProxyAgent/);
  assert.match(patched, /ctx\.stopListenMqtt = stopListening/);
  assert.match(patched, /ctx\.stopListenMqtt !== stopListening/);
  assert.match(patched, /stopListening\(\);\s*listenMqtt/);
  assert.match(patched, /readyTimeout = setTimeout/);
  assert.match(patched, /ctx\.__eclipseMqttStopRequested = false/);
  assert.match(patched, /listenerGeneration = ctx\.__eclipseMqttGeneration/);
  assert.match(patched, /generation !== \(ctx\.__eclipseMqttGeneration/);
  assert.match(patched, /ctx\.__eclipseMqttStopRequested\) return/);
  assert.equal(patchMqttSource(patched), patched);
});

test("legacy image download is HTTPS-only and metered through the configured proxy", () => {
  const patched = patchChangeAvatarSource(avatarFixture);
  assert.match(patched, /target\.protocol !== "https:"/);
  assert.match(patched, /httpsAgent: imageAgent, proxy: false/);
  assert.match(patched, /instrumentAgent\(new HttpsProxyAgent/);
  assert.equal(patchChangeAvatarSource(patched), patched);
});

test("legacy patch refuses changed upstream transport anchors", () => {
  assert.throws(() => patchUtilsSource(utilsFixture.replace("request.post(url, op, callback);", "request.put(url, op, callback);")), /Expected exactly 4 shared request calls/);
  assert.throws(() => patchMqttSource(mqttFixture.replace("var agent = new HttpsProxyAgent(ctx.globalOptions.proxy);", "var agent = new HttpsProxyAgent(proxy);")), /MQTT proxy agent construction changed/);
  assert.throws(() => patchMqttSource(mqttFixture.replace("const rTimeout = setTimeout", "const timeout = setTimeout")), /MQTT readiness timeout changed/);
  assert.throws(() => patchChangeAvatarSource(avatarFixture.replace('Fetch.get(link, { responseType: "stream" })', "Fetch.get(link)")), /Direct image download changed/);
});


test("legacy stop API prevents late sequence-ID responses from reviving MQTT", () => {
  const fixture = [
    '"use strict";',
    'module.exports = function (defaultFuncs, api, ctx) {',
    '  return function stopListenMqtt() {',
    '    if (!ctx.mqttClient) throw new Error("Not connected to MQTT");',
    '  };',
    '};',
  ].join("\n");
  const patched = patchStopListenMqttSource(fixture);
  assert.match(patched, /ctx\.__eclipseMqttStopRequested = true/);
  assert.match(patched, /ctx\.__eclipseMqttGeneration = \(ctx\.__eclipseMqttGeneration \|\| 0\) \+ 1/);
  assert.match(patched, /ctx\.stopListenMqtt\(\)/);
  assert.match(patched, /if \(!client\) return true/);
  assert.equal(patchStopListenMqttSource(patched), patched);
  assert.throws(() => patchStopListenMqttSource('"use strict"; module.exports = () => {};'), /stopListenMqtt API source changed/);
});
