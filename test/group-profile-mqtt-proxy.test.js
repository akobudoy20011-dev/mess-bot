"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { runNameCycleTick, registerGroupProfileRoutes, handleGroupProfileEvent } = require("../groupProfileRoutes");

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


test("normal name lock restores directly from a human thread-name event without profile reads", async () => {
  const threadId = "event-driven-name-lock";
  const updates = [];
  const db = {
    async query(sql, params) {
      if (sql.includes("SELECT expected_title FROM group_photo_guard")) {
        assert.deepEqual(params, [threadId]);
        return { rows: [{ expected_title: "Protected GC title" }] };
      }
      if (sql.includes("UPDATE group_photo_guard SET last_restore_at")) {
        updates.push(params);
        return { rows: [] };
      }
      if (sql.includes("CREATE TABLE IF NOT EXISTS group_targeted_laugh_reactions")) {
        return { rows: [] };
      }
      throw new Error("Unexpected query: " + sql);
    },
  };
  const calls = [];
  const api = {
    ctx: { mqttClient: { connected: true } },
    getCurrentUserID: () => "111111111",
    setTitle: async (title, id) => calls.push({ title, id }),
    getThreadInfo: () => { throw new Error("name lock should not depend on profile lookup"); },
    getThreadList: () => { throw new Error("name lock should not depend on thread-list lookup"); },
  };
  const app = {
    get() {},
    patch() {},
    put() {},
  };

  registerGroupProfileRoutes(app, {
    auth: (_req, _res, next) => next?.(),
    getApi: () => api,
    isKnownGroup: id => id === threadId,
    db,
  });

  const handled = await handleGroupProfileEvent(api, {
    type: "event",
    logMessageType: "log:thread-name",
    threadID: threadId,
    author: "222222222",
  });

  assert.equal(handled, true);
  assert.deepEqual(calls, [{ title: "Protected GC title", id: threadId }]);
  assert.equal(updates.length, 1);
});
