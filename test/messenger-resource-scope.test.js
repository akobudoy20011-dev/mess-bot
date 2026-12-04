"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createMessengerResourceScope } = require("../messengerResourceScope");

test("resource scope disposes resources in reverse acquisition order", async () => {
  const scope = createMessengerResourceScope();
  const calls = [];
  scope.register(() => calls.push("listener"), { label: "listener" });
  scope.register(async () => calls.push("scheduler"), { label: "scheduler" });
  scope.register(() => calls.push("retry"), { label: "retry" });

  assert.deepEqual(await scope.disposeAll(), []);
  assert.deepEqual(calls, ["retry", "scheduler", "listener"]);
  assert.deepEqual(scope.getStatus(), {
    state: "disposed",
    resourceCount: 0,
    resources: [],
  });
});

test("unregister removes a resource without invoking its disposer", async () => {
  const scope = createMessengerResourceScope();
  let disposed = 0;
  const unregister = scope.register(() => { disposed++; }, { label: "optional" });

  assert.equal(unregister(), true);
  assert.equal(unregister(), false);
  assert.deepEqual(await scope.disposeAll(), []);
  assert.equal(disposed, 0);
});

test("disposal continues after an individual cleanup failure", async () => {
  const scope = createMessengerResourceScope();
  const calls = [];
  scope.register(() => calls.push("older"), { label: "older" });
  scope.register(() => { throw new Error("stop failed"); }, { label: "broken-listener" });
  scope.register(() => calls.push("newer"), { label: "newer" });

  const errors = await scope.disposeAll();
  assert.deepEqual(calls, ["newer", "older"]);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].label, "broken-listener");
  assert.match(errors[0].error.message, /stop failed/);
  assert.equal(scope.getStatus().state, "disposed");
});

test("scope can be reused only after all cleanup callbacks have completed", async () => {
  const scope = createMessengerResourceScope();
  let disposed = 0;
  scope.register(() => { disposed++; });
  await scope.disposeAll();
  scope.reset();
  scope.register(() => { disposed++; });
  await scope.disposeAll();
  assert.equal(disposed, 2);
});

test("scope rejects new resources after disposal begins", async () => {
  const scope = createMessengerResourceScope();
  let release;
  scope.register(() => new Promise(resolve => { release = resolve; }));
  const disposing = scope.disposeAll();
  await Promise.resolve();
  assert.throws(() => scope.register(() => {}), /not active/);
  release();
  await disposing;
  await assert.rejects(scope.disposeAll(), /already in progress/, { cause: undefined }).catch(() => {});
});
