"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

test("proxy usage meter accounts for instrumented sockets and hard-stops at 1.8 GB", async () => {
  const meter = require("../messengerProxyUsage");
  let limitCalled = false;
  const db = {
    async query(sql) {
      if (/SELECT uploaded_bytes/.test(sql)) return { rows: [] };
      return { rows: [] };
    }
  };
  await meter.initialize(db, { onLimit: () => { limitCalled = true; } });
  const socket = new EventEmitter();
  socket.bytesRead = 0;
  socket.bytesWritten = 0;
  socket.destroyed = false;
  socket.destroy = function destroy() { this.destroyed = true; this.emit("close"); };

  const agent = {
    callback: async () => socket
  };
  meter.instrumentAgent(agent);
  const returned = await agent.callback();
  assert.equal(returned, socket);

  socket.bytesWritten = 1_000_000_000;
  socket.bytesRead = 800_000_000;
  meter.sampleSockets();

  const status = meter.getStatus();
  assert.equal(status.blocked, true);
  assert.equal(status.hard_stop_bytes, 1_800_000_000);
  assert.ok(status.used_bytes >= 1_800_000_000);
  assert.equal(socket.destroyed, true);
  assert.equal(limitCalled, true);
});

test("proxy bandwidth policy reserves 10 percent of the 2 GB allowance", () => {
  const meter = require("../messengerProxyUsage");
  assert.deepEqual(meter.constants, {
    MONTHLY_ALLOWANCE_BYTES: 2_000_000_000,
    HARD_STOP_BYTES: 1_800_000_000,
    WARNING_BYTES: 1_400_000_000,
    CRITICAL_BYTES: 1_700_000_000
  });
});


test("monthly rollover succeeds when the previous cycle has no pending usage", async () => {
  const meterPath = require.resolve("../messengerProxyUsage");
  delete require.cache[meterPath];
  const meter = require(meterPath);
  let now = new Date("2026-11-30T15:59:00.000Z");
  const selectedCycles = [];
  const db = {
    async query(sql, params = []) {
      if (/SELECT uploaded_bytes/.test(sql)) {
        selectedCycles.push(params[0]);
        return { rows: params[0] === "2026-12" ? [{ uploaded_bytes: "120", downloaded_bytes: "80" }] : [] };
      }
      return { rows: [] };
    },
  };
  await meter.initialize(db, { now: () => now });
  assert.equal(meter.getStatus().cycle, "2026-11");
  now = new Date("2026-11-30T16:00:00.000Z");
  await meter.refreshMonthlyCycleIfNeeded();
  const status = meter.getStatus();
  assert.equal(status.cycle, "2026-12");
  assert.equal(status.ready, true);
  assert.equal(status.blocked, false);
  assert.equal(status.used_bytes, 200);
  assert.deepEqual(selectedCycles, ["2026-11", "2026-12"]);
});

test("monthly rollover persists pending previous-cycle usage before loading the next cycle", async () => {
  const meterPath = require.resolve("../messengerProxyUsage");
  delete require.cache[meterPath];
  const meter = require(meterPath);
  let now = new Date("2026-11-30T15:59:00.000Z");
  const writes = [];
  const db = {
    async query(sql, params = []) {
      if (/SELECT uploaded_bytes/.test(sql)) return { rows: [] };
      if (/INSERT INTO eclipse_messenger_proxy_usage/.test(sql)) writes.push(params);
      return { rows: [] };
    },
  };
  await meter.initialize(db, { now: () => now });
  const socket = new EventEmitter();
  socket.bytesRead = 0;
  socket.bytesWritten = 0;
  socket.destroyed = false;
  socket.destroy = function destroy() { this.destroyed = true; this.emit("close"); };
  meter.trackSocket(socket);
  socket.bytesWritten = 1_000;
  meter.sampleSockets();
  assert.ok(meter.getStatus().used_bytes > 0);
  now = new Date("2026-11-30T16:00:00.000Z");
  await meter.refreshMonthlyCycleIfNeeded();
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], "2026-11");
  assert.equal(meter.getStatus().cycle, "2026-12");
  assert.equal(meter.getStatus().ready, true);
  socket.destroy();
});


test("monthly rollover retries safely after a transient previous-cycle persistence failure", async () => {
  const meterPath = require.resolve("../messengerProxyUsage");
  delete require.cache[meterPath];
  const meter = require(meterPath);
  let now = new Date("2026-11-30T15:59:00.000Z");
  let insertAttempts = 0;
  const db = {
    async query(sql, params = []) {
      if (/SELECT uploaded_bytes/.test(sql)) return { rows: [] };
      if (/INSERT INTO eclipse_messenger_proxy_usage/.test(sql)) {
        insertAttempts += 1;
        if (insertAttempts === 1) throw new Error("temporary database outage");
      }
      return { rows: [] };
    },
  };
  await meter.initialize(db, { now: () => now });
  const socket = new EventEmitter();
  socket.bytesRead = 0;
  socket.bytesWritten = 0;
  socket.destroyed = false;
  socket.destroy = function destroy() { this.destroyed = true; this.emit("close"); };
  meter.trackSocket(socket);
  socket.bytesWritten = 1_000;
  meter.sampleSockets();
  now = new Date("2026-11-30T16:00:00.000Z");

  await meter.refreshMonthlyCycleIfNeeded();
  assert.equal(meter.getStatus().cycle, "2026-11");
  assert.equal(meter.getStatus().ready, false);
  assert.equal(meter.getStatus().blocked, true);

  await meter.refreshMonthlyCycleIfNeeded();
  assert.equal(insertAttempts, 2);
  assert.equal(meter.getStatus().cycle, "2026-12");
  assert.equal(meter.getStatus().ready, true);
  assert.equal(meter.getStatus().blocked, false);
});


test("legacy request sockets are attached to the shared bandwidth meter", async () => {
  const meterPath = require.resolve("../messengerProxyUsage");
  delete require.cache[meterPath];
  const meter = require(meterPath);
  const db = {
    async query(sql) {
      if (/SELECT uploaded_bytes/.test(sql)) return { rows: [] };
      return { rows: [] };
    }
  };
  await meter.initialize(db);
  const request = new EventEmitter();
  request.socketAttached = false;
  const socket = new EventEmitter();
  socket.bytesRead = 0;
  socket.bytesWritten = 0;
  socket.destroyed = false;
  socket.destroy = function destroy() { this.destroyed = true; this.emit("close"); };

  assert.equal(meter.trackRequest(request), request);
  request.emit("socket", socket);
  socket.bytesWritten = 120_000;
  meter.sampleSockets();
  assert.ok(meter.getStatus().used_bytes >= 126_000);
  socket.destroy();
});

test("legacy request accounting fails closed for objects without socket events", () => {
  const meter = require("../messengerProxyUsage");
  assert.throws(() => meter.trackRequest({}), /socket event/);
});

test("legacy request accounting tracks sockets across redirects or retries", async () => {
  const meterPath = require.resolve("../messengerProxyUsage");
  delete require.cache[meterPath];
  const meter = require(meterPath);
  const db = {
    async query(sql) {
      if (/SELECT uploaded_bytes/.test(sql)) return { rows: [] };
      return { rows: [] };
    }
  };
  await meter.initialize(db);
  const request = new EventEmitter();
  meter.trackRequest(request);
  const sockets = [1, 2].map(() => {
    const socket = new EventEmitter();
    socket.bytesRead = 0;
    socket.bytesWritten = 0;
    socket.destroyed = false;
    socket.destroy = function destroy() { this.destroyed = true; this.emit("close"); };
    return socket;
  });
  request.emit("socket", sockets[0]);
  request.emit("socket", sockets[1]);
  sockets[0].bytesWritten = 1_000;
  sockets[1].bytesRead = 2_000;
  meter.sampleSockets();
  assert.ok(meter.getStatus().used_bytes >= 3_150);
  sockets.forEach(socket => socket.destroy());
});
