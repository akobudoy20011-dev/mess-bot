"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  startTyping,
  stopTyping,
  typeBeforeSend,
} = require("../typingIndicator");

function createApi() {
  const calls = [];
  return {
    calls,
    sendTypingIndicator(active, threadID, callback) {
      calls.push({ active, threadID });
      if (typeof callback === "function") callback(null);
      return Promise.resolve();
    },
  };
}

test("typing indicator start is idempotent and stop closes the state", () => {
  const api = createApi();

  assert.equal(startTyping(api, "thread-1"), true);
  assert.equal(startTyping(api, "thread-1"), true);
  assert.deepEqual(api.calls, [{ active: true, threadID: "thread-1" }]);

  assert.equal(stopTyping(api, "thread-1"), true);
  assert.deepEqual(api.calls, [
    { active: true, threadID: "thread-1" },
    { active: false, threadID: "thread-1" },
  ]);
});

test("typeBeforeSend sends once and always stops the indicator", async () => {
  const api = createApi();
  let sends = 0;

  const result = await typeBeforeSend(
    api,
    "thread-2",
    "hello",
    { ms: 0 },
    async () => {
      sends += 1;
      return "sent";
    }
  );

  assert.equal(result, "sent");
  assert.equal(sends, 1);
  assert.deepEqual(api.calls, [
    { active: false, threadID: "thread-2" },
  ]);
});

test("aborting a typing wait prevents the queued send and stops typing", async () => {
  const api = createApi();
  const controller = new AbortController();
  let sends = 0;

  const pending = typeBeforeSend(
    api,
    "thread-3",
    "hello",
    { ms: 5_000, signal: controller.signal },
    async () => {
      sends += 1;
      return true;
    }
  );

  controller.abort();
  const result = await pending;

  assert.equal(result, false);
  assert.equal(sends, 0);
  assert.deepEqual(api.calls, [
    { active: true, threadID: "thread-3" },
    { active: false, threadID: "thread-3" },
  ]);
});

test("invalid typing durations fail closed to an immediate send", async () => {
  const api = createApi();
  let sends = 0;

  const result = await typeBeforeSend(
    api,
    "thread-4",
    "hello",
    { ms: Number.NaN },
    async () => {
      sends += 1;
      return true;
    }
  );

  assert.equal(result, true);
  assert.equal(sends, 1);
  assert.deepEqual(api.calls, [
    { active: false, threadID: "thread-4" },
  ]);
});
