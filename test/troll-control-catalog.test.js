"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { MODES, GROUP_PRESETS, getTrollControlCatalog } = require("../trollControlCatalog");
const { createBurstRoastSettings } = require("../burstRoastSettings");

test("catalog separates implemented features from selectable per-group presets", () => {
  const catalog = getTrollControlCatalog();
  const byId = new Map(catalog.modes.map(mode => [mode.id, mode]));

  assert.equal(catalog.version, 1);
  assert.equal(catalog.selection_changes_runtime, false);
  for (const id of ["banat", "normal-spam", "dogmode", "custom-text", "burst", "roast", "jaiden-target", "pm-center", "pm-battles", "social-chaos-games"]) {
    assert.equal(byId.get(id)?.status, "available", id + " should be backed by an existing feature");
  }
  for (const id of ["normal", "quiet", "peace", "off"]) {
    assert.equal(byId.get(id)?.status, "available", id + " should be an implemented group preset");
    assert.equal(byId.get(id)?.surface, "Group settings");
  }
  assert.equal(byId.get("chaos")?.status, "planned", "Chaos must not be exposed as an automated global mode");
  assert.deepEqual(catalog.group_presets.map(preset => preset.id), GROUP_PRESETS.map(preset => preset.id));
  assert.equal(MODES.length, catalog.modes.length);
});

test("catalog responses do not expose mutable internal arrays", () => {
  const first = getTrollControlCatalog();
  first.modes[0].controls.push("mutated");
  first.group_presets[0].settings.bot_enabled = false;
  const fresh = getTrollControlCatalog();
  assert.equal(fresh.modes[0].controls.includes("mutated"), false);
  assert.equal(fresh.group_presets[0].settings.bot_enabled, true);
});

test("dashboard catalog route is authenticated and read-only", () => {
  const routes = {};
  const app = {
    get(path, ...handlers) { routes[path] = handlers; },
    put() {},
    post() {},
  };
  const service = createBurstRoastSettings({ db: { query: async () => ({ rows: [] }) } });
  service.registerRoutes(app, (_req, _res, next) => next());

  const handler = routes["/api/dashboard/troll-control/catalog"]?.at(-1);
  assert.equal(typeof handler, "function");
  let body;
  let cacheControl;
  handler({}, {
    setHeader(name, value) { if (name === "Cache-Control") cacheControl = value; },
    json(value) { body = value; },
  });
  assert.equal(cacheControl, "no-store");
  assert.equal(body.ok, true);
  assert.equal(body.catalog.modes.length, MODES.length);

  const statusHandler = routes["/api/dashboard/troll-control/status"]?.at(-1);
  assert.equal(typeof statusHandler, "function");
  let statusBody;
  let statusCacheControl;
  statusHandler({}, {
    setHeader(name, value) { if (name === "Cache-Control") statusCacheControl = value; },
    json(value) { statusBody = value; },
  });
  assert.equal(statusCacheControl, "no-store");
  assert.equal(statusBody.ok, true);
  assert.equal(statusBody.status.active_count, 0);
  assert.deepEqual(statusBody.status.active_runs, []);
});


test("group profiles accept only known groups and supported presets without applying them", async () => {
  const routes = { get: {}, put: {}, post: {} };
  const db = {
    async query(sql, params) {
      if (String(sql).includes("RETURNING thread_id")) {
        return { rows: [{ thread_id: params[0], mode_id: params[1], updated_at: "2026-12-02T00:00:00.000Z" }] };
      }
      return { rows: [] };
    },
  };
  const service = createBurstRoastSettings({ db, isKnownGroup: id => id === "known-group" });
  const app = {
    get(path, ...handlers) { routes.get[path] = handlers; },
    put(path, ...handlers) { routes.put[path] = handlers; },
    post(path, ...handlers) { routes.post[path] = handlers; },
  };
  const auth = (_req, _res, next) => next();
  service.registerRoutes(app, auth);

  const putHandlers = routes.put["/api/dashboard/troll-control/profiles/:threadId"];
  assert.equal(putHandlers[0], auth, "central dashboard role middleware must protect profile writes");
  let response;
  await putHandlers.at(-1)({
    params: { threadId: "known-group" },
    body: { mode_id: "quiet" },
  }, {
    status(code) { this.statusCode = code; return this; },
    json(value) { response = value; },
  });
  assert.equal(response.ok, true);
  assert.equal(response.runtime_changed, false);
  assert.equal(response.profile.thread_id, "known-group");
  assert.equal(response.profile.mode_id, "quiet");

  let invalidResponse;
  await putHandlers.at(-1)({
    params: { threadId: "known-group" },
    body: { mode_id: "dogmode" },
  }, {
    status(code) { this.statusCode = code; return this; },
    json(value) { invalidResponse = value; },
  });
  assert.equal(invalidResponse.ok, false);

  let unknownGroupResponse;
  await putHandlers.at(-1)({
    params: { threadId: "unknown-group" },
    body: { mode_id: "normal" },
  }, {
    status(code) { this.statusCode = code; return this; },
    json(value) { unknownGroupResponse = value; },
  });
  assert.equal(unknownGroupResponse.ok, false);
});

test("applying a saved preset changes only group switches and rollback restores the exact previous values", async () => {
  const routes = { get: {}, put: {}, post: {} };
  const previousSettings = { bot_enabled: true, roast_enabled: true, slash_pool_enabled: true, fun_enabled: false };
  let currentSettings = { ...previousSettings };
  let savedPrevious = null;
  let savedMode = "quiet";
  const db = {
    async getThreadSettings() { return { ...currentSettings }; },
    async query(sql, params = []) {
      const query = String(sql);
      if (query.includes("SELECT mode_id, previous_settings")) {
        return { rows: [{ mode_id: savedMode, previous_settings: savedPrevious }] };
      }
      if (query.includes("SELECT previous_settings")) {
        return { rows: [{ previous_settings: savedPrevious }] };
      }
      if (query.includes("COALESCE(previous_settings")) {
        savedPrevious = JSON.parse(params[1]);
        return { rows: [] };
      }
      if (query.includes("SET previous_settings = NULL")) {
        savedPrevious = null;
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  const service = createBurstRoastSettings({
    db,
    isKnownGroup: id => id === "known-group",
    applyGroupSettings: async (_threadId, updates) => {
      currentSettings = { ...currentSettings, ...updates };
      return { ...currentSettings };
    },
  });
  const app = {
    get(path, ...handlers) { routes.get[path] = handlers; },
    put(path, ...handlers) { routes.put[path] = handlers; },
    post(path, ...handlers) { routes.post[path] = handlers; },
  };
  service.registerRoutes(app, (_req, _res, next) => next());

  let applied;
  await routes.post["/api/dashboard/troll-control/profiles/:threadId/apply"].at(-1)({
    params: { threadId: "known-group" }, body: {},
  }, {
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(value) { applied = value; },
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.rollback_available, true);
  assert.deepEqual(currentSettings, { bot_enabled: true, roast_enabled: false, slash_pool_enabled: false, fun_enabled: true });

  let rolledBack;
  await routes.post["/api/dashboard/troll-control/profiles/:threadId/rollback"].at(-1)({
    params: { threadId: "known-group" }, body: {},
  }, {
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(value) { rolledBack = value; },
  });
  assert.equal(rolledBack.ok, true);
  assert.equal(rolledBack.restored, true);
  assert.deepEqual(currentSettings, previousSettings);
  assert.equal(savedPrevious, null);
});
