"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { runNameCycleTick } = require("../groupProfileRoutes");

function makeDb(threadId, names) {
  const updates = [];
  return {
    updates,
    async query(sql, params) {
      if (sql.startsWith("SELECT thread_id, name_cycle_names")) {
        return { rows: [{ thread_id: threadId, name_cycle_names: names, name_cycle_index: 0 }] };
      }
      if (sql.startsWith("UPDATE group_photo_guard SET name_cycle_index")) {
        updates.push(params);
        return { rows: [] };
      }
      throw new Error("Unexpected query: " + sql);
    },
  };
}

test("name cycling checks the raw Messenger MQTT client behind the traffic proxy", async () => {
  const names = Array.from({ length: 10 }, (_, index) => "Protected " + (index + 1));
  const db = makeDb("wrapped-without-mqtt", names);
  let titleCalls = 0;
  const raw = {
    ctx: {},
    setTitle: async () => { titleCalls += 1; },
  };
  const api = {
    __eclipseTrafficRawApi: raw,
    setTitle: async () => { titleCalls += 1; },
  };

  await runNameCycleTick({ db, getApi: () => api });

  assert.equal(titleCalls, 0, "a proxy must not hide a missing raw MQTT client");
  assert.equal(db.updates.length, 0, "the cycle index must not advance when no mutation was sent");
});

test("name cycling proceeds through the proxy when the raw MQTT client is connected", async () => {
  const names = Array.from({ length: 10 }, (_, index) => "Protected " + (index + 1));
  const db = makeDb("wrapped-with-mqtt", names);
  const calls = [];
  const raw = {
    ctx: { mqttClient: { connected: true } },
    setTitle: async (title, threadId) => calls.push({ title, threadId }),
  };
  const api = {
    __eclipseTrafficRawApi: raw,
    setTitle: async () => { throw new Error("proxy method should not be used for raw compatibility call"); },
  };

  await runNameCycleTick({ db, getApi: () => api });

  assert.deepEqual(calls, [{ title: "Protected 1", threadId: "wrapped-with-mqtt" }]);
  assert.equal(db.updates.length, 1);
});
