"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createDiscordRuntimeAdapter, EVENT_PREFIX } = require("../discordRuntimeAdapter");

class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
    this.stdinWrites = [];
    this.stdin = { destroyed: false, write: value => { this.stdinWrites.push(String(value)); return true; } };
    this.exitCode = null;
    this.signalCode = null;
    this.killedWith = [];
  }
  kill(signal) {
    this.killedWith.push(signal);
    if (signal === "SIGTERM" || signal === "SIGKILL") {
      setImmediate(() => {
        this.exitCode = signal === "SIGTERM" ? 0 : 1;
        this.emit("exit", this.exitCode, signal);
      });
    }
    return true;
  }
  sendEvent(event) {
    this.stdout.emit("data", Buffer.from(EVENT_PREFIX + JSON.stringify(event) + "\n"));
  }
}

test("Discord adapter requires a token without starting a child", async () => {
  const previous = process.env.DISCORD_BOT_TOKEN;
  delete process.env.DISCORD_BOT_TOKEN;
  let spawned = false;
  const adapter = createDiscordRuntimeAdapter({
    spawn() { spawned = true; throw new Error("must not spawn"); },
    logger: { info() {}, warn() {}, error() {} },
  });
  await assert.rejects(adapter.start(), /DISCORD_BOT_TOKEN is not configured/);
  assert.equal(spawned, false);
  if (previous !== undefined) process.env.DISCORD_BOT_TOKEN = previous;
});

test("Discord adapter waits for ready, reports health, and stops only its child", async () => {
  const previous = process.env.DISCORD_BOT_TOKEN;
  process.env.DISCORD_BOT_TOKEN = "test-token-not-real";
  const child = new FakeChild();
  const adapter = createDiscordRuntimeAdapter({
    spawn() {
      setImmediate(() => child.sendEvent({ type: "ready", metrics: { gateway_connected: true, connection_state: "CONNECTED" } }));
      return child;
    },
    startupTimeoutMs: 100,
    stopTimeoutMs: 100,
    logger: { info() {}, warn() {}, error() {} },
  });
  const handle = await adapter.start();
  assert.equal(await handle.health(), true);
  await handle.stop();
  assert.deepEqual(child.killedWith, ["SIGTERM"]);
  assert.equal(await handle.health(), false);
  assert.equal(adapter.getMetrics().gateway_connected, false);
  if (previous === undefined) delete process.env.DISCORD_BOT_TOKEN;
  else process.env.DISCORD_BOT_TOKEN = previous;
});

test("Discord adapter rejects a child that never becomes ready", async () => {
  const previous = process.env.DISCORD_BOT_TOKEN;
  process.env.DISCORD_BOT_TOKEN = "test-token-not-real";
  const child = new FakeChild();
  const adapter = createDiscordRuntimeAdapter({
    spawn() { return child; },
    startupTimeoutMs: 10,
    stopTimeoutMs: 50,
    logger: { info() {}, warn() {}, error() {} },
  });
  await assert.rejects(adapter.start(), /readiness timed out/);
  assert.ok(child.killedWith.includes("SIGTERM"));
  if (previous === undefined) delete process.env.DISCORD_BOT_TOKEN;
  else process.env.DISCORD_BOT_TOKEN = previous;
});

test("Discord adapter forwards child RPG requests to the host and writes the reply to child stdin", async () => {
  const previous = process.env.DISCORD_BOT_TOKEN;
  process.env.DISCORD_BOT_TOKEN = "test-token-not-real";
  const child = new FakeChild();
  let received;
  const adapter = createDiscordRuntimeAdapter({
    spawn() {
      setImmediate(() => child.sendEvent({ type: "ready" }));
      return child;
    },
    onEvent: async (event, sendToChild) => {
      if (event.type !== "rpg_command") return;
      received = event;
      sendToChild({ type: "rpg_response", request_id: event.request_id, ok: true });
    },
    startupTimeoutMs: 100,
    stopTimeoutMs: 100,
    logger: { info() {}, warn() {}, error() {} },
  });
  const handle = await adapter.start();
  child.sendEvent({ type: "rpg_command", request_id: "rpc-1", command: "profile" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(received.request_id, "rpc-1");
  assert.deepEqual(JSON.parse(child.stdinWrites[0]), {
    type: "rpg_response", request_id: "rpc-1", ok: true,
  });
  await handle.stop();
  if (previous === undefined) delete process.env.DISCORD_BOT_TOKEN;
  else process.env.DISCORD_BOT_TOKEN = previous;
});


test("Discord adapter exposes validated heartbeat telemetry", async () => {
  const previous = process.env.DISCORD_BOT_TOKEN;
  process.env.DISCORD_BOT_TOKEN = "test-token-not-real";
  const child = new FakeChild();
  const adapter = createDiscordRuntimeAdapter({
    spawn() {
      setImmediate(() => child.sendEvent({
        type: "ready",
        metrics: {
          guild_count: 3, member_count: 240, latency_ms: 42.5,
          command_count: 19, command_error_count: 2,
          registered_command_count: 12, active_game_sessions: 1,
          uptime_seconds: 360,
          gateway_connected: true, connection_state: "CONNECTED",
          commands: [{ name: "game", description: "Play a game" }],
          guilds: [{ id: "123", name: "ECLIPSE", member_count: 240, commands_completed: 14, commands_failed: 1 }],
        },
      }));
      return child;
    },
    startupTimeoutMs: 100,
    stopTimeoutMs: 100,
    logger: { info() {}, warn() {}, error() {} },
  });
  const handle = await adapter.start();
  const metrics = adapter.getMetrics();
  assert.equal(metrics.available, true);
  assert.equal(metrics.guild_count, 3);
  assert.equal(metrics.member_count, 240);
  assert.equal(metrics.latency_ms, 42.5);
  assert.equal(metrics.command_count, 19);
  assert.equal(metrics.command_error_count, 2);
  assert.deepEqual(metrics.commands, [{ name: "game", description: "Play a game" }]);
  assert.deepEqual(metrics.guilds, [{ id: "123", name: "ECLIPSE", member_count: 240, commands_completed: 14, commands_failed: 1 }]);
  assert.equal(metrics.stale, false);
  await handle.stop();
  if (previous === undefined) delete process.env.DISCORD_BOT_TOKEN;
  else process.env.DISCORD_BOT_TOKEN = previous;
});


test("Discord adapter does not report healthy while the gateway is disconnected but heartbeats continue", async () => {
  const previous = process.env.DISCORD_BOT_TOKEN;
  process.env.DISCORD_BOT_TOKEN = "test-token-not-real";
  const child = new FakeChild();
  const adapter = createDiscordRuntimeAdapter({
    spawn() {
      setImmediate(() => child.sendEvent({
        type: "ready",
        metrics: { gateway_connected: true, connection_state: "CONNECTED" },
      }));
      return child;
    },
    startupTimeoutMs: 100,
    stopTimeoutMs: 100,
    logger: { info() {}, warn() {}, error() {} },
  });
  const handle = await adapter.start();
  assert.equal(await handle.health(), true);
  child.sendEvent({
    type: "heartbeat",
    metrics: { gateway_connected: false, connection_state: "DISCONNECTED" },
  });
  assert.equal(await handle.health(), false);
  assert.equal(handle.healthReason(), "Discord gateway is disconnected.");
  assert.equal(adapter.getMetrics().gateway_connected, false);
  await handle.stop();
  if (previous === undefined) delete process.env.DISCORD_BOT_TOKEN;
  else process.env.DISCORD_BOT_TOKEN = previous;
});


test("Discord adapter preserves a global API rate-limit failure instead of hiding it behind exit code", async () => {
  const previous = process.env.DISCORD_BOT_TOKEN;
  process.env.DISCORD_BOT_TOKEN = "test-token-not-real";
  const child = new FakeChild();
  const adapter = createDiscordRuntimeAdapter({
    spawn() {
      setImmediate(() => {
        child.sendEvent({ type: "fatal", message: "HTTP 429: blocked from accessing our API due to global rate limits" });
        child.emit("exit", 1, null);
      });
      return child;
    },
    startupTimeoutMs: 100,
    stopTimeoutMs: 100,
    logger: { info() {}, warn() {}, error() {} },
  });
  await assert.rejects(adapter.start(), /429|global rate limits/i);
  if (previous === undefined) delete process.env.DISCORD_BOT_TOKEN;
  else process.env.DISCORD_BOT_TOKEN = previous;
});
