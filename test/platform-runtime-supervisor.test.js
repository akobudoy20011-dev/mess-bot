"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPlatformRuntimeSupervisor, RUNTIME_STATES } = require("../platformRuntimeSupervisor");

function makeStore(initial = {}) {
  const state = new Map(Object.entries(initial).map(([platform, enabled]) => [platform, enabled]));
  return {
    state,
    async getState(platform) { return { platform, enabled: state.get(platform) === true }; },
    async listStates() { return ["messenger", "discord"].map(platform => ({ platform, enabled: state.get(platform) === true })); },
    async setEnabled(platform, enabled) { state.set(platform, enabled); },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test("platform runtimes start and stop independently", async () => {
  const store = makeStore();
  let messengerStarts = 0, discordStarts = 0, messengerStops = 0, discordStops = 0;
  const supervisor = createPlatformRuntimeSupervisor({
    store,
    adapters: {
      messenger: { async start() { messengerStarts++; return { async stop() { messengerStops++; } }; }, async stop() {} },
      discord: { async start() { discordStarts++; return { async stop() { discordStops++; } }; }, async stop() {} },
    },
    logger: { error() {} },
  });
  await supervisor.enable("messenger");
  await supervisor.enable("discord");
  await supervisor.disable("messenger");
  assert.equal((await supervisor.getStatus("messenger")).state, RUNTIME_STATES.STOPPED);
  assert.equal((await supervisor.getStatus("discord")).state, RUNTIME_STATES.RUNNING);
  assert.deepEqual([messengerStarts, discordStarts, messengerStops, discordStops], [1, 1, 1, 0]);
});

test("concurrent enable requests do not start the same adapter twice", async () => {
  const gate = deferred();
  let starts = 0;
  const supervisor = createPlatformRuntimeSupervisor({
    store: makeStore(),
    adapters: { messenger: { async start() { starts++; await gate.promise; return { async stop() {} }; }, async stop() {} } },
    logger: { error() {} },
  });
  const a = supervisor.enable("messenger");
  const b = supervisor.enable("messenger");
  await Promise.resolve();
  gate.resolve();
  await Promise.all([a, b]);
  assert.equal(starts, 1);
});

test("a platform start failure does not affect the other platform", async () => {
  const supervisor = createPlatformRuntimeSupervisor({
    store: makeStore(),
    adapters: {
      messenger: { async start() { throw new Error("messenger unavailable"); }, async stop() {} },
      discord: { async start() { return { async stop() {} }; }, async stop() {} },
    },
    logger: { error() {} },
  });
  await assert.rejects(supervisor.enable("messenger"), /messenger unavailable/);
  await supervisor.enable("discord");
  assert.equal((await supervisor.getStatus("messenger")).state, RUNTIME_STATES.FAILED);
  assert.equal((await supervisor.getStatus("discord")).state, RUNTIME_STATES.RUNNING);
  assert.equal((await supervisor.getStatus("messenger")).desiredEnabled, true);
});

test("saved enabled platforms restore while missing/disabled platforms remain off", async () => {
  const store = makeStore({ discord: true });
  const starts = { messenger: 0, discord: 0 };
  const supervisor = createPlatformRuntimeSupervisor({
    store,
    adapters: {
      messenger: { async start() { starts.messenger++; return {}; }, async stop() {} },
      discord: { async start() { starts.discord++; return {}; }, async stop() {} },
    },
    logger: { error() {} },
  });
  await supervisor.restoreDesiredStates();
  assert.deepEqual(starts, { messenger: 0, discord: 1 });
  assert.equal((await supervisor.getStatus("messenger")).state, RUNTIME_STATES.STOPPED);
  assert.equal((await supervisor.getStatus("discord")).state, RUNTIME_STATES.RUNNING);
});

test("health checks can report an unhealthy running adapter", async () => {
  const supervisor = createPlatformRuntimeSupervisor({
    store: makeStore(),
    adapters: { discord: { async start() { return { async health() { return false; } }; }, async stop() {} } },
    logger: { error() {} },
  });
  await supervisor.enable("discord");
  const status = await supervisor.getStatus("discord");
  assert.equal(status.state, RUNTIME_STATES.RUNNING);
  assert.equal(status.healthy, false);
});


test("adapters without an explicit stop operation are rejected before starting", async () => {
  let starts = 0;
  const supervisor = createPlatformRuntimeSupervisor({
    store: makeStore(),
    adapters: { messenger: { async start() { starts++; return {}; } } },
    logger: { error() {} },
  });
  await assert.rejects(supervisor.enable("messenger"), /stop adapter is required/);
  assert.equal(starts, 0);
  assert.equal((await supervisor.getStatus("messenger")).state, RUNTIME_STATES.STOPPED);
});

test("unsupported platform names are rejected", async () => {
  const supervisor = createPlatformRuntimeSupervisor({ store: makeStore(), adapters: {}, logger: { error() {} } });
  await assert.rejects(supervisor.enable("telegram"), /Unsupported platform/);
});
