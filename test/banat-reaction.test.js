"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { applyBanatSelfReaction } = require("../banat-human");

test("Banat reaction passes both messageID and threadID to ws3-fca", () => {
  let call;
  const api = {
    setMessageReaction: (...args) => { call = args; },
    setMessageReactionMqtt: () => { throw new Error("should prefer setMessageReaction"); },
  };

  assert.equal(applyBanatSelfReaction(api, "😆", "sent-123", "thread-456"), true);
  assert.equal(call[0], "😆");
  assert.deepEqual(call[1], { messageID: "sent-123", threadID: "thread-456" });
  assert.equal(typeof call[2], "function");
  call[2](null);
});

test("Banat reaction uses the descriptor form for the MQTT fallback", () => {
  let call;
  const api = {
    setMessageReactionMqtt: (...args) => { call = args; },
  };

  assert.equal(applyBanatSelfReaction(api, "❤️", "sent-abc", "thread-def"), true);
  assert.equal(call[0], "❤️");
  assert.deepEqual(call[1], { messageID: "sent-abc", threadID: "thread-def" });
  assert.equal(typeof call[2], "function");
});

test("Banat reaction skips malformed targets without calling Messenger", () => {
  let calls = 0;
  const api = { setMessageReaction: () => { calls += 1; } };

  assert.equal(applyBanatSelfReaction(api, "😆", "sent-123", ""), false);
  assert.equal(calls, 0);
});
