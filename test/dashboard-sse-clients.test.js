"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createDashboardSseClients } = require("../dashboardSseClients");

test("dashboard SSE clients broadcast and remove disconnected responses", () => {
  const clients = createDashboardSseClients();
  const writes = [];
  const response = { write: value => writes.push(value), end() {} };
  assert.equal(clients.add(response), true);
  assert.equal(clients.size, 1);
  clients.broadcast("event: update\n\n");
  assert.deepEqual(writes, ["event: update\n\n"]);
  clients.remove(response);
  assert.equal(clients.size, 0);
  clients.broadcast("event: ignored\n\n");
  assert.deepEqual(writes, ["event: update\n\n"]);
});

test("dashboard SSE shutdown clears heartbeat timers and ends every response", async () => {
  const clients = createDashboardSseClients();
  let heartbeats = 0;
  let ended = 0;
  const responseA = { write() {}, end() { ended += 1; } };
  const responseB = { write() {}, end() { ended += 1; } };
  const timerA = setInterval(() => { heartbeats += 1; }, 5);
  const timerB = setInterval(() => { heartbeats += 1; }, 5);
  clients.add(responseA, timerA);
  clients.add(responseB, timerB);
  assert.equal(clients.size, 2);
  clients.closeAll();
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(ended, 2);
  assert.equal(heartbeats, 0);
  assert.equal(clients.size, 0);
});
