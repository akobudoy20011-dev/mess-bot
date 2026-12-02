"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { MODES, getTrollControlCatalog } = require("../trollControlCatalog");
const { createBurstRoastSettings } = require("../burstRoastSettings");

test("catalog separates implemented capabilities from proposed global presets", () => {
  const catalog = getTrollControlCatalog();
  const byId = new Map(catalog.modes.map(mode => [mode.id, mode]));

  assert.equal(catalog.version, 1);
  assert.equal(catalog.selection_changes_runtime, false);
  for (const id of ["banat", "normal-spam", "dogmode", "custom-text", "burst", "roast", "jaiden-target", "pm-center", "pm-battles", "social-chaos-games"]) {
    assert.equal(byId.get(id)?.status, "available", id + " should be backed by an existing feature");
  }
  for (const id of ["quiet", "peace", "chaos", "global-off"]) {
    assert.equal(byId.get(id)?.status, "planned", id + " must not be advertised as an existing global mode");
    assert.equal(byId.get(id)?.surface, null);
  }
  assert.equal(MODES.length, catalog.modes.length);
});

test("catalog responses do not expose mutable internal arrays", () => {
  const first = getTrollControlCatalog();
  first.modes[0].controls.push("mutated");
  assert.equal(getTrollControlCatalog().modes[0].controls.includes("mutated"), false);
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


test("group profiles are owner-only, group-scoped, and do not alter runtime", async () => {
  const routes = { get: {}, put: {} };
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
    post() {},
  };
  service.registerRoutes(app, (_req, _res, next) => next());

  const putHandlers = routes.put["/api/dashboard/troll-control/profiles/:threadId"];
  assert.equal(typeof putHandlers[putHandlers.length - 1], "function");
  const ownerGate = putHandlers[1];
  let deniedStatus;
  ownerGate({ dashboardAccount: { role: "operator" } }, {
    status(code) { deniedStatus = code; return this; },
    json() {},
  }, () => assert.fail("operator must not pass the owner-only profile gate"));
  assert.equal(deniedStatus, 403);

  let response;
  await putHandlers[putHandlers.length - 1]({
    params: { threadId: "known-group" },
    body: { mode_id: "banat" },
  }, {
    status(code) { this.statusCode = code; return this; },
    json(value) { response = value; },
  });
  assert.equal(response.ok, true);
  assert.equal(response.runtime_changed, false);
  assert.equal(response.profile.thread_id, "known-group");
  assert.equal(response.profile.mode_id, "banat");

  let invalidResponse;
  await putHandlers[putHandlers.length - 1]({
    params: { threadId: "known-group" },
    body: { mode_id: "quiet" },
  }, {
    status(code) { this.statusCode = code; return this; },
    json(value) { invalidResponse = value; },
  });
  assert.equal(invalidResponse.ok, false);
});
