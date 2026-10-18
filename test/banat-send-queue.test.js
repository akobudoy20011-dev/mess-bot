"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createBanatSendQueue } = require("../banat-send-queue");

test("Banat queue rotates across groups instead of draining one group's backlog", async () => {
  const queue = createBanatSendQueue({ intervalMs: 0 });
  const sent = [];
  const jobs = [
    queue.enqueue("gc-1", async () => { sent.push("gc-1-a"); }),
    queue.enqueue("gc-1", async () => { sent.push("gc-1-b"); }),
    queue.enqueue("gc-2", async () => { sent.push("gc-2-a"); }),
    queue.enqueue("gc-3", async () => { sent.push("gc-3-a"); }),
  ];
  await Promise.all(jobs);
  assert.deepEqual(sent, ["gc-1-a", "gc-2-a", "gc-3-a", "gc-1-b"]);
});

test("Banat queue waits the configured gap after the previous send completes", async () => {
  let now = 100;
  const waits = [];
  const queue = createBanatSendQueue({
    intervalMs: 4000,
    now: () => now,
    sleep: async (ms) => { waits.push(ms); now += ms; },
  });
  await Promise.all([
    queue.enqueue("gc-1", async () => { now += 900; }),
    queue.enqueue("gc-2", async () => { now += 300; }),
  ]);
  assert.deepEqual(waits, [4000]);
  assert.equal(now, 5300);
});

test("Banat queue continues after a failed send and rejects invalid jobs", async () => {
  const queue = createBanatSendQueue({ intervalMs: 0 });
  await assert.rejects(queue.enqueue("", async () => true), /thread ID/);
  const sent = [];
  const first = queue.enqueue("gc-1", async () => { throw new Error("send failed"); });
  const second = queue.enqueue("gc-2", async () => { sent.push("sent"); return "ok"; });
  await assert.rejects(first, /send failed/);
  assert.equal(await second, "ok");
  assert.deepEqual(sent, ["sent"]);
});
