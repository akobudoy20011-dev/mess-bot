"use strict";

process.env.ALLOWED_GC_ID = "scheduler-test-thread";

const test = require("node:test");
const assert = require("node:assert/strict");
const scheduler = require("../scheduler");

function createApi(sent = []) {
  return {
    sendMessage(text, threadID, callback) {
      sent.push({ text, threadID });
      setImmediate(() => callback(null, { messageID: "test-" + sent.length }));
    },
  };
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}



test("scheduler enforces the group lock and sends no more than MAX_BATCH per start", async () => {
  const sent = [];
  const api = createApi(sent);

  await assert.rejects(
    scheduler.startSession(api, "another-thread"),
    /ALLOWED_GC_ID/
  );

  const messages = Array.from({ length: 22 }, (_, index) => "message " + (index + 1));
  assert.deepEqual(
    scheduler.enqueueItems("scheduler-test-thread", messages),
    { queued: 22, added: 22 }
  );

  const firstRun = scheduler.startSession(api, "scheduler-test-thread", {
    baseMinutes: 0.00001,
    onBeforeSend: async (_api, _threadID, text) => text.toUpperCase(),
  });

  await assert.rejects(
    scheduler.startSession(api, "scheduler-test-thread", { baseMinutes: 0.00001 }),
    /already active/
  );

  const firstResult = await firstRun;
  assert.equal(firstResult.sentThisBatch, scheduler.MAX_BATCH);
  assert.equal(firstResult.pending, 2);
  assert.equal(sent.length, scheduler.MAX_BATCH);
  assert.equal(sent[0].text, "MESSAGE 1");
  assert.ok(sent.every(item => item.threadID === "scheduler-test-thread"));

  const secondResult = await scheduler.startSession(
    api,
    "scheduler-test-thread",
    { baseMinutes: 0.00001 }
  );
  assert.equal(secondResult.sentThisBatch, 2);
  assert.equal(secondResult.pending, 0);
});

test("stopSession interrupts the active delay and keeps unsent messages queued", async () => {
  const sent = [];
  const api = createApi(sent);

  scheduler.enqueueItems("scheduler-test-thread", ["first", "second"]);
  const run = scheduler.startSession(api, "scheduler-test-thread", {
    baseMinutes: 1,
  });

  await wait(20);
  assert.equal(scheduler.stopSession("scheduler-test-thread"), true);

  const result = await run;
  assert.equal(result.stopped, true);
  assert.equal(result.sentThisBatch, 1);
  assert.equal(result.pending, 1);
  assert.equal(sent.length, 1);
  assert.equal(scheduler.stopSession("scheduler-test-thread"), false);
});



test("stopSession interrupts the active delay and keeps unsent messages queued", async () => {
  const sent = [];
  const api = createApi(sent);

  scheduler.enqueueItems("scheduler-test-thread", ["first", "second"]);
  const run = scheduler.startSession(api, "scheduler-test-thread", {
    baseMinutes: 1,
  });

  await wait(20);
  assert.equal(scheduler.stopSession("scheduler-test-thread"), true);

  const result = await run;
  assert.equal(result.stopped, true);
  assert.equal(result.sentThisBatch, 1);
  assert.equal(result.pending, 1);
  assert.equal(sent.length, 1);
  assert.equal(scheduler.stopSession("scheduler-test-thread"), false);
});

test("queue rejects more than 700 items and invalid message entries", () => {
  assert.throws(
    () => scheduler.enqueueItems(
      "scheduler-test-thread",
      Array.from({ length: 701 }, () => "message")
    ),
    /at most 700/
  );
  assert.throws(
    () => scheduler.enqueueItems("scheduler-test-thread", ["valid", "  "]),
    /empty or invalid/
  );
});
