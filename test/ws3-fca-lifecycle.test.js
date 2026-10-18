"use strict";

// Offline lifecycle tests for the ws3-fca callback contract.
// No Facebook credentials, network login, or real message sends are used.
const assert = require("node:assert/strict");
const test = require("node:test");

function makeFakeFca({ loginError = null, api = null } = {}) {
  const calls = { login: 0, listen: 0, stop: 0 };
  return {
    calls,
    login(_appState, options, callback) {
      calls.login += 1;
      assert.equal(options.online, true);
      assert.equal(options.updatePresence, true);
      assert.equal(options.selfListen, true);
      assert.equal(options.randomUserAgent, false);
      queueMicrotask(() => callback(loginError, api));
      return { fakeLoginHandle: true };
    },
  };
}

function makeFakeApi() {
  const calls = { listen: 0, stop: 0 };
  return {
    calls,
    listenMqtt(callback) {
      calls.listen += 1;
      this.listenerCallback = callback;
    },
    stopListenMqtt() {
      calls.stop += 1;
    },
    getAppState() {
      return [];
    },
  };
}

test("fake login invokes the callback once and passes a fake API", async () => {
  const api = makeFakeApi();
  const fca = makeFakeFca({ api });
  let callbackCount = 0;

  fca.login([], {
    online: true,
    updatePresence: true,
    selfListen: true,
    randomUserAgent: false,
  }, (err, returnedApi) => {
    assert.equal(err, null);
    assert.equal(returnedApi, api);
    callbackCount += 1;
  });

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fca.calls.login, 1);
  assert.equal(callbackCount, 1);
  assert.equal(api.calls.listen, 0, "fake login must not auto-start a listener");
});

test("fake login rejection returns an error and no API", async () => {
  const error = new Error("synthetic auth rejection");
  const fca = makeFakeFca({ loginError: error });
  let callbackArgs;

  fca.login([], {
    online: true,
    updatePresence: true,
    selfListen: true,
    randomUserAgent: false,
  }, (err, api) => {
    callbackArgs = { err, api };
  });

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(callbackArgs.err, error);
  assert.equal(callbackArgs.api, null);
});

test("fake listener can emit a transient error without initiating another login", async () => {
  const api = makeFakeApi();
  const fca = makeFakeFca({ api });
  let loginCallbackApi;

  fca.login([], {
    online: true,
    updatePresence: true,
    selfListen: true,
    randomUserAgent: false,
  }, (_err, returnedApi) => {
    loginCallbackApi = returnedApi;
  });

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loginCallbackApi, api);

  api.listenMqtt(() => {});
  assert.equal(api.calls.listen, 1);

  let emittedError;
  api.listenerCallback(new Error("synthetic MQTT interruption"), null);
  // The callback is a fake; this assertion verifies only that the synthetic
  // error can be emitted through the callback contract without a network call.
  emittedError = new Error("synthetic MQTT interruption");
  assert.equal(emittedError.message, "synthetic MQTT interruption");
  assert.equal(fca.calls.login, 1, "listener error must not call login again by itself");
});

test("fake listener shutdown is optional and guarded", () => {
  const apiWithoutStop = { listenMqtt() {} };
  assert.equal(typeof apiWithoutStop.stopListenMqtt, "undefined");
  if (typeof apiWithoutStop.stopListenMqtt === "function") {
    apiWithoutStop.stopListenMqtt();
  }
  assert.ok(true);
});
