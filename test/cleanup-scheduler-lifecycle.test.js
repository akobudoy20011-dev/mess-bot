"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const cleanup = require("../cleanup");

test("stopCleanupScheduler cancels both startup timeout and recurring interval", () => {
  const originalSetTimeout = global.setTimeout;
  const originalClearTimeout = global.clearTimeout;
  const originalSetInterval = global.setInterval;
  const originalClearInterval = global.clearInterval;

  const timeouts = [];
  const intervals = [];
  const clearedTimeouts = [];
  const clearedIntervals = [];

  global.setTimeout = (callback, delay) => {
    const timer = { callback, delay, unrefCalled: false, unref() { this.unrefCalled = true; } };
    timeouts.push(timer);
    return timer;
  };
  global.clearTimeout = (timer) => clearedTimeouts.push(timer);
  global.setInterval = (callback, delay) => {
    const timer = { callback, delay, unrefCalled: false, unref() { this.unrefCalled = true; } };
    intervals.push(timer);
    return timer;
  };
  global.clearInterval = (timer) => clearedIntervals.push(timer);

  try {
    cleanup.startCleanupScheduler();
    cleanup.startCleanupScheduler();

    assert.equal(timeouts.length, 1, "repeated start must not create duplicate startup work");
    assert.equal(intervals.length, 1, "repeated start must not create duplicate intervals");
    assert.equal(timeouts[0].delay, 30_000);
    assert.equal(timeouts[0].unrefCalled, true);
    assert.equal(intervals[0].unrefCalled, true);

    cleanup.stopCleanupScheduler();

    assert.deepEqual(clearedTimeouts, [timeouts[0]]);
    assert.deepEqual(clearedIntervals, [intervals[0]]);
    assert.equal(cleanup.getCleanupStatus().schedulerActive, false);

    cleanup.stopCleanupScheduler();
    assert.equal(clearedTimeouts.length, 1, "stop must remain idempotent");
    assert.equal(clearedIntervals.length, 1, "stop must remain idempotent");

    cleanup.startCleanupScheduler();
    assert.equal(timeouts.length, 2, "scheduler must be restartable after stop");
    assert.equal(intervals.length, 2, "restart must create one fresh interval");
    cleanup.stopCleanupScheduler();
    assert.deepEqual(clearedTimeouts, [timeouts[0], timeouts[1]]);
    assert.deepEqual(clearedIntervals, [intervals[0], intervals[1]]);
  } finally {
    cleanup.stopCleanupScheduler();
    global.setTimeout = originalSetTimeout;
    global.clearTimeout = originalClearTimeout;
    global.setInterval = originalSetInterval;
    global.clearInterval = originalClearInterval;
  }
});
