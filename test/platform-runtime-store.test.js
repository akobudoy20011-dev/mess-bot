"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizePlatform, createPlatformRuntimeStore } = require("../platformRuntimeStore");

function makeDb() {
  const calls = [];
  const state = new Map();
  const identities = new Map();
  return {
    calls,
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes("INSERT INTO eclipse_platform_runtime_state")) {
        const row = { platform: params[0], enabled: params[1], updated_at: "now", updated_by: params[2] };
        state.set(params[0], row);
        return { rows: [row] };
      }
      if (sql.includes("SELECT platform, enabled, updated_at, updated_by FROM eclipse_platform_runtime_state WHERE")) {
        return { rows: state.has(params[0]) ? [state.get(params[0])] : [] };
      }
      if (sql.includes("SELECT platform, enabled, updated_at, updated_by")) {
        return { rows: [...state.values()] };
      }
      if (sql.includes("INSERT INTO eclipse_platform_identities")) {
        const row = { platform: params[0], external_user_id: params[1], canonical_user_id: params[2], metadata: JSON.parse(params[3]) };
        identities.set(params[0] + ":" + params[1], row);
        return { rows: [row] };
      }
      if (sql.includes("FROM eclipse_platform_identities")) {
        const row = identities.get(params[0] + ":" + params[1]);
        return { rows: row ? [row] : [] };
      }
      return { rows: [] };
    },
  };
}

test("platform names are normalized and restricted", () => {
  assert.equal(normalizePlatform(" Messenger "), "messenger");
  assert.equal(normalizePlatform("DISCORD"), "discord");
  assert.throws(() => normalizePlatform("telegram"), /Unsupported platform/);
});

test("unknown platform state is safely disabled", async () => {
  const db = makeDb();
  const store = createPlatformRuntimeStore(db);
  assert.deepEqual(await store.getState("discord"), {
    platform: "discord", enabled: false, updated_at: null, updated_by: null,
  });
});

test("platform enablement is independently persisted", async () => {
  const store = createPlatformRuntimeStore(makeDb());
  await store.setEnabled("messenger", true, "owner");
  await store.setEnabled("discord", false, "owner");
  assert.equal((await store.getState("messenger")).enabled, true);
  assert.equal((await store.getState("discord")).enabled, false);
  assert.deepEqual((await store.listStates()).map(item => [item.platform, item.enabled]), [
    ["messenger", true], ["discord", false],
  ]);
});

test("identity mapping is scoped by platform", async () => {
  const store = createPlatformRuntimeStore(makeDb());
  await store.linkIdentity("messenger", "123", "user-1", { displayName: "Messenger user" });
  await store.linkIdentity("discord", "123", "user-2", { displayName: "Discord user" });
  assert.equal((await store.resolveIdentity("messenger", "123")).canonical_user_id, "user-1");
  assert.equal((await store.resolveIdentity("discord", "123")).canonical_user_id, "user-2");
  assert.equal(await store.resolveIdentity("discord", ""), null);
});

test("invalid state updates and identity inputs are rejected", async () => {
  const store = createPlatformRuntimeStore(makeDb());
  await assert.rejects(store.setEnabled("messenger", "true"), /boolean/);
  await assert.rejects(store.linkIdentity("messenger", "", "user-1"), /required/);
  await assert.rejects(store.linkIdentity("messenger", "123", "user-1", []), /metadata/);
});

test("schema initialization is idempotent per store instance", async () => {
  const db = makeDb();
  const store = createPlatformRuntimeStore(db);
  await Promise.all([store.ensureSchema(), store.ensureSchema(), store.getState("messenger")]);
  assert.equal(db.calls.filter(call => call.sql.includes("CREATE TABLE IF NOT EXISTS eclipse_platform_runtime_state")).length, 1);
  assert.equal(db.calls.filter(call => call.sql.includes("CREATE TABLE IF NOT EXISTS eclipse_platform_identities")).length, 1);
});
