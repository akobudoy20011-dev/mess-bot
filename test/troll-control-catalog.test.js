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
