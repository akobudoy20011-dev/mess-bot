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
      setImmediate(() => child.sendEvent({ type: "ready" }));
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
