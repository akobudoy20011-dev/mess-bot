"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { applyBanatSelfReaction } = require("../banat-human");

test("Banat reaction uses ws3-fca native message ID, callback, and force signature", () => {
  let call;
  const api = {
    setMessageReaction: (...args) => { call = args; },
    setMessageReactionMqtt: () => { throw new Error("should prefer setMessageReaction"); },
  };

  assert.equal(applyBanatSelfReaction(api, "😆", "sent-123", "thread-456"), true);
  assert.equal(call[0], "😆");
  assert.equal(call[1], "sent-123");
  assert.equal(typeof call[2], "function");
  assert.equal(call[3], true);
  call[2](null);
});

test("Banat reaction uses message ID and thread ID for the MQTT adapter", () => {
  let call;
  const api = {
    setMessageReactionMqtt: (...args) => { call = args; },
  };

  assert.equal(applyBanatSelfReaction(api, "❤️", "sent-abc", "thread-def"), true);
  assert.equal(call[0], "❤️");
  assert.equal(call[1], "sent-abc");
  assert.equal(call[2], "thread-def");
  assert.equal(typeof call[3], "function");
});

test("Banat reaction retries the legacy MQTT signature if thread-aware call throws", () => {
  const calls = [];
  const api = {
    setMessageReactionMqtt: (...args) => {
      calls.push(args);
      if (calls.length === 1) throw new Error("legacy adapter");
    },
  };

  assert.equal(applyBanatSelfReaction(api, "🔥", "sent-xyz", "thread-xyz"), true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][0], "🔥");
  assert.equal(calls[1][1], "sent-xyz");
  assert.equal(typeof calls[1][2], "function");
});

test("Banat reaction skips malformed targets without calling Messenger", () => {
  let calls = 0;
  const api = { setMessageReaction: () => { calls += 1; } };

  assert.equal(applyBanatSelfReaction(api, "😆", "sent-123", ""), false);
  assert.equal(calls, 0);
});
