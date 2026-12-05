"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const createMessengerHousekeeping = require("../messenger-housekeeping");

function createFakeScheduler() {
  const created = [];
  const cleared = [];
  return {
    created,
    cleared,
    setIntervalFn(callback, delay) {
      const timer = {
        callback,
        delay,
        unrefCalled: false,
        unref() { this.unrefCalled = true; },
      };
      created.push(timer);
      return timer;
    },
    clearIntervalFn(timer) { cleared.push(timer); },
  };
}

test("Messenger housekeeping starts once, stops both intervals, and restarts cleanly", () => {
  const scheduler = createFakeScheduler();
  let incomingRuns = 0;
  let trafficRuns = 0;
  let workerRuns = 0;
  let queued = true;

  const housekeeping = createMessengerHousekeeping({
    cleanupIncomingEventDedup: () => { incomingRuns++; },
    trafficCleanup: () => { trafficRuns++; },
    hasQueuedTrafficSends: () => queued,
    trafficStartWorker: () => { workerRuns++; },
    setIntervalFn: scheduler.setIntervalFn,
    clearIntervalFn: scheduler.clearIntervalFn,
  });

  housekeeping.start();
  housekeeping.start();
  assert.equal(scheduler.created.length, 2);
  assert.deepEqual(housekeeping.getStatus(), {
    running: true,
    incomingCleanupRunning: true,
    trafficCleanupRunning: true,
  });
  assert.equal(scheduler.created[0].delay, 30_000);
  assert.equal(scheduler.created[1].delay, 15_000);
  assert.ok(scheduler.created.every(timer => timer.unrefCalled));

  scheduler.created[0].callback();
  scheduler.created[1].callback();
  assert.equal(incomingRuns, 1);
  assert.equal(trafficRuns, 1);
  assert.equal(workerRuns, 1);

  queued = false;
  scheduler.created[1].callback();
  assert.equal(workerRuns, 1, "traffic worker only restarts when sends are queued");

  housekeeping.stop();
  housekeeping.stop();
  assert.equal(scheduler.cleared.length, 2);
  assert.deepEqual(housekeeping.getStatus(), {
    running: false,
    incomingCleanupRunning: false,
    trafficCleanupRunning: false,
  });

  housekeeping.start();
  assert.equal(scheduler.created.length, 4);
  housekeeping.stop();
  assert.equal(scheduler.cleared.length, 4);
});

test("Messenger housekeeping rejects incomplete callback contracts", () => {
  assert.throws(
    () => createMessengerHousekeeping({}),
    /cleanupIncomingEventDedup must be a function/
  );
});

test("Messenger housekeeping rolls back the first timer if the second timer cannot start", () => {
  const cleared = [];
  let calls = 0;
  assert.throws(() => createMessengerHousekeeping({
    cleanupIncomingEventDedup() {},
    trafficCleanup() {},
    hasQueuedTrafficSends() { return false; },
    trafficStartWorker() {},
    setIntervalFn(callback, delay) {
      calls++;
      if (calls === 2) throw new Error("scheduler unavailable");
      return { callback, delay };
    },
    clearIntervalFn(timer) { cleared.push(timer); },
  }).start(), /scheduler unavailable/);
  assert.equal(calls, 2);
  assert.equal(cleared.length, 1);
});
