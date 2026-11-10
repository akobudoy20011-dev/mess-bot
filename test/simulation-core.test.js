"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const GaussianEngine = require("../core/simulation/gaussian-engine");
const ConcurrencyManager = require("../core/simulation/concurrency-manager");
const sessionRegistry = require("../core/simulation/session-registry");
const runtimeAdapter = require("../core/existing/existing-runtime-adapters");

test("Gaussian samples are deterministic for a fixed seed and stay within configured bounds", () => {
  const left = new GaussianEngine(9876);
  const right = new GaussianEngine(9876);
  const a = Array.from({ length: 20 }, () => left.generateSample(100, 10));
  const b = Array.from({ length: 20 }, () => right.generateSample(100, 10));
  assert.deepEqual(a, b);
  assert.ok(a.every((value) => value >= 75 && value <= 125));
});

test("Gaussian engine rejects invalid parameters and handles zero deviation", () => {
  const engine = new GaussianEngine(1);
  assert.equal(engine.generateSample(42, 0), 42);
  assert.throws(() => engine.generateSample(Number.NaN, 1), /mean must be finite/);
  assert.throws(() => engine.generateSample(1, -1), /stdDev must be finite/);
});

test("concurrency manager enforces its active limit and releases slots idempotently", async () => {
  const manager = new ConcurrencyManager(1, 2, 1000);
  const release = await manager.acquireSlot();
  const queued = manager.acquireSlot();
  assert.equal(manager.getStats().activeTasks, 1);
  release();
  release();
  const releaseSecond = await queued;
  assert.equal(manager.getStats().activeTasks, 1);
  releaseSecond();
  assert.equal(manager.getStats().activeTasks, 0);
});

test("concurrency manager rejects waiting work during shutdown without leaking queue entries", async () => {
  const manager = new ConcurrencyManager(1, 3, 1000);
  const release = await manager.acquireSlot();
  const waiting = manager.acquireSlot();
  manager.shutdown("test shutdown");
  await assert.rejects(waiting, /test shutdown/);
  release();
  assert.deepEqual(manager.getStats(), {
    activeTasks: 0,
    waitingTasks: 0,
    closed: true,
    maxConcurrency: 1,
    globalLimit: 3,
  });
  await assert.rejects(manager.acquireSlot(), /Admission is closed/);
});

test("session registry isolates thread metrics and bounds sample history", () => {
  sessionRegistry.clearRegistry();
  sessionRegistry.recordMetrics("thread-a", 120);
  const other = sessionRegistry.recordMetrics("thread-b", 240);
  assert.equal(other.messageCount, 1);
  assert.equal(sessionRegistry.getOrCreateSession("thread-a").messageCount, 1);
  for (let i = 0; i < 110; i += 1) sessionRegistry.recordMetrics("thread-a", i);
  assert.equal(sessionRegistry.getOrCreateSession("thread-a").simulatedLatencyHistory.length, 100);
  sessionRegistry.clearRegistry();
});

test("runtime adapter ignores non-text events and accepts text events without an API handle", () => {
  assert.equal(runtimeAdapter.processMessageEventShadow({ threadID: "thread-a", attachments: [] }), false);
  assert.equal(runtimeAdapter.processMessageEventShadow({ threadID: "thread-a", body: "   " }), false);
  assert.equal(runtimeAdapter.processMessageEventShadow({ threadID: "thread-a", body: "hello world" }), true);
});
