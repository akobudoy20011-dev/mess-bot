"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createGameSendQueue } = require("../game-send-queue");

test("game sends are serialized and spaced per group", async () => {
  let now = 100;
  const waits = [];
  const sent = [];
  const queue = createGameSendQueue({
    intervalMs: 700,
    now: () => now,
    sleep: async (ms) => { waits.push(ms); now += ms; },
  });
  await Promise.all([
    queue.enqueue("group-a", async () => { sent.push("a1"); now += 100; }),
    queue.enqueue("group-a", async () => { sent.push("a2"); now += 50; }),
    queue.enqueue("group-a", async () => { sent.push("a3"); }),
  ]);
  assert.deepEqual(sent, ["a1", "a2", "a3"]);
  assert.deepEqual(waits, [700, 700]);
});

test("one group's game backlog does not block another group", async () => {
  const queue = createGameSendQueue({ intervalMs: 0 });
  const sent = [];
  await Promise.all([
    queue.enqueue("group-a", async () => { await new Promise((resolve) => setTimeout(resolve, 15)); sent.push("a"); }),
    queue.enqueue("group-a", async () => { sent.push("a2"); }),
    queue.enqueue("group-b", async () => { sent.push("b"); }),
  ]);
  assert.equal(sent[0], "b");
  assert.equal(sent.includes("a2"), true);
});

test("excess game sends are rejected instead of building an unbounded flood", async () => {
  const queue = createGameSendQueue({ intervalMs: 0, maxPendingPerThread: 2 });
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  const first = queue.enqueue("group-a", async () => hold);
  const second = queue.enqueue("group-a", async () => "second");
  await assert.rejects(queue.enqueue("group-a", async () => "overflow"), { code: "GAME_QUEUE_FULL" });
  release("first");
  assert.equal(await first, "first");
  assert.equal(await second, "second");
});

test("invalid game send jobs are rejected", async () => {
  const queue = createGameSendQueue({ intervalMs: 0 });
  await assert.rejects(queue.enqueue("", async () => true), { code: "GAME_QUEUE_INVALID_JOB" });
});
