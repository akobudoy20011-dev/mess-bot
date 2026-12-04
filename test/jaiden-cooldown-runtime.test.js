"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createJaidenCooldownRuntime } = require("../jaiden-cooldown-runtime");

function fakeTimers() {
  const timers = [];
  const cleared = [];
  return {
    timers,
    cleared,
    setTimeoutFn(callback, delay) {
      const timer = { callback, delay, unrefCalled: false, unref() { this.unrefCalled = true; } };
      timers.push(timer);
      return timer;
    },
    clearTimeoutFn(timer) { cleared.push(timer); },
  };
}

test("Jaiden cooldown extends the timer and dispatches only the latest reply", () => {
  const clock = fakeTimers();
  const accepted = [];
  const runtime = createJaidenCooldownRuntime({
    accept: (thread, job) => accepted.push([thread, job.message]),
    ...clock,
  });
  runtime.schedule("gc", "target", { message: "first" }, { interval_seconds: 5 });
  runtime.schedule("gc", "target", { message: "latest" }, { interval_seconds: 7 });
  assert.equal(clock.timers.length, 2);
  assert.equal(clock.timers[0].delay, 5000);
  assert.equal(clock.timers[1].delay, 7000);
  assert.deepEqual(clock.cleared, [clock.timers[0]]);
  clock.timers[1].callback();
  assert.deepEqual(accepted, [["gc", "latest"]]);
  assert.equal(runtime.getStatus().pendingThreads, 0);
});

test("ignore mode preserves an existing timer without replacing the latest job", () => {
  const clock = fakeTimers();
  const accepted = [];
  const runtime = createJaidenCooldownRuntime({
    accept: (_thread, job) => accepted.push(job.message),
    ...clock,
  });
  runtime.schedule("gc", "target", { message: "first" }, { interval_seconds: 5 });
  runtime.schedule("gc", "target", { message: "ignored" }, { cooldown_mode: "ignore" });
  assert.equal(clock.timers.length, 1);
  clock.timers[0].callback();
  assert.deepEqual(accepted, ["first"]);
});

test("stop cancels pending cooldowns and restart accepts fresh work", () => {
  const clock = fakeTimers();
  const accepted = [];
  const runtime = createJaidenCooldownRuntime({
    accept: (_thread, job) => accepted.push(job.message),
    ...clock,
  });
  runtime.schedule("gc", "target", { message: "before-stop" });
  runtime.stop();
  clock.timers[0].callback();
  assert.deepEqual(accepted, []);
  assert.equal(runtime.schedule("gc", "target", { message: "while-stopped" }), false);
  assert.deepEqual(runtime.start(), { started: true, alreadyRunning: false });
  runtime.schedule("gc", "target", { message: "after-restart" });
  clock.timers[1].callback();
  assert.deepEqual(accepted, ["after-restart"]);
  runtime.stop();
});

test("clear removes only the requested thread and start/stop are idempotent", () => {
  const clock = fakeTimers();
  const runtime = createJaidenCooldownRuntime({ accept() {}, ...clock });
  runtime.start();
  runtime.schedule("gc-a", "target", { message: "a" });
  runtime.schedule("gc-b", "target", { message: "b" });
  assert.equal(runtime.clear("gc-a"), 1);
  assert.equal(runtime.getStatus().pendingThreads, 1);
  runtime.stop();
  runtime.stop();
  assert.equal(runtime.getStatus().pendingThreads, 0);
});
