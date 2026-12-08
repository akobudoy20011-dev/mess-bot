"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { stopMqttListener } = require("../messengerMqttLifecycle");

test("prefers the disposer returned by listenMqtt", () => {
  let calls = 0;
  const result = stopMqttListener({ api: {}, stopHandle: () => { calls += 1; } });
  assert.equal(calls, 1);
  assert.equal(result.method, "listener-handle");
});

test("falls back to the legacy raw API stop method", () => {
  let calls = 0;
  const rawApi = { stopListenMqtt: () => { calls += 1; } };
  const result = stopMqttListener({ api: { __eclipseTrafficRawApi: rawApi }, rawApi });
  assert.equal(calls, 1);
  assert.equal(result.method, "raw-api.stopListenMqtt");
});

test("closes the ws3-fca 3.5.2 MQTT client when no stop method is exposed", () => {
  let args;
  const rawApi = { ctx: { mqttClient: { end: (...values) => { args = values; } } } };
  const result = stopMqttListener({ api: { __eclipseTrafficRawApi: rawApi }, rawApi });
  assert.deepEqual(args, [true]);
  assert.equal(result.method, "mqtt-client.end");
});

test("does not report success when an active API has no closable MQTT transport", () => {
  assert.throws(
    () => stopMqttListener({ api: {}, rawApi: {} }),
    /did not expose an MQTT stop handle or client/
  );
});

test("treats an absent API as already detached", () => {
  assert.deepEqual(stopMqttListener({}), { detached: true, method: "no-active-listener" });
});
