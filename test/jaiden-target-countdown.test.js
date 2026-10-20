"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createJaidenTargetCountdown, ENDING_PHRASE } = require("../jaiden-target-countdown");

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test("selected target inactivity starts a separate-message count and exact ending phrase", async () => {
  const sent = [];
  const countdown = createJaidenTargetCountdown({
    inactivityMs: 10,
    countIntervalMs: 2,
    sendMessage: async (_api, message, threadID) => { sent.push({ message, threadID }); },
  });

  countdown.noteTargetActivity({ threadID: "thread-a", targetID: "target-a", api: {} });
  await wait(280);

  assert.equal(sent.length, 101);
  assert.deepEqual(sent.slice(0, 3).map(item => item.message), ["1", "2", "3"]);
  assert.equal(sent[99].message, "100");
  assert.equal(sent[100].message, ENDING_PHRASE);
  assert.ok(sent.every(item => item.threadID === "thread-a"));
  assert.equal(countdown.isCounting("thread-a"), false);
  countdown.stop("thread-a");
});

test("only the selected target cancels a count; other speakers are suppressed", async () => {
  const sent = [];
  const countdown = createJaidenTargetCountdown({
    // Long enough to distinguish cancellation from a fresh inactivity cycle.
    inactivityMs: 100,
    countIntervalMs: 1_000,
    sendMessage: async (_api, message) => { sent.push(message); },
  });

  countdown.noteTargetActivity({ threadID: "thread-b", targetID: "target-b", api: {} });
  await wait(120);
  assert.equal(countdown.isCounting("thread-b"), true);
  assert.deepEqual(sent, ["1"]);

  assert.deepEqual(
    countdown.handleIncomingMessage({ threadID: "thread-b", senderID: "other", api: {} }),
    { suppress: true, cancelled: false }
  );
  assert.deepEqual(
    countdown.handleIncomingMessage({ threadID: "thread-b", senderID: "target-b", api: {} }),
    { suppress: false, cancelled: true }
  );
  assert.equal(countdown.isCounting("thread-b"), false);

  const sentAtCancellation = sent.length;
  await wait(35);
  assert.equal(sent.length, sentAtCancellation);
  countdown.stop("thread-b");
});

test("new target activity restarts the five-minute-style inactivity timer", async () => {
  const sent = [];
  const countdown = createJaidenTargetCountdown({
    inactivityMs: 30,
    countIntervalMs: 2,
    sendMessage: async (_api, message) => { sent.push(message); },
  });

  countdown.noteTargetActivity({ threadID: "thread-c", targetID: "target-c", api: {} });
  await wait(20);
  countdown.noteTargetActivity({ threadID: "thread-c", targetID: "target-c", api: {} });
  await wait(15);
  assert.equal(countdown.isCounting("thread-c"), false);
  await wait(25);
  assert.equal(countdown.isCounting("thread-c"), true);
  countdown.stop("thread-c");
});
