"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { primaryOnlyDashboardScope } = require("../legacyDashboardScope");

function invoke(req) {
  const headers = {};
  let statusCode = 200;
  let payload = null;
  let nextCalled = false;
  const res = {
    set(name, value) { headers[name] = value; return this; },
    status(code) { statusCode = code; return this; },
    json(value) { payload = value; return this; },
  };
  primaryOnlyDashboardScope(req, res, () => { nextCalled = true; });
  return { headers, statusCode, payload, nextCalled };
}

test("legacy dashboard routes declare Bot A scope and reject Bot B account IDs", () => {
  const result = invoke({
    path: "/api/dashboard/groups/123456789/leave",
    query: {},
    body: {},
    get(name) { return name.toLowerCase() === "x-messenger-account-id" ? "bot-b-42" : undefined; },
  });
  assert.equal(result.statusCode, 409);
  assert.equal(result.payload.code, "LEGACY_ROUTE_PRIMARY_ONLY");
  assert.equal(result.headers["X-Dashboard-Account-Scope"], "primary-only");
  assert.equal(result.headers["X-Bot-B-Supported"], "false");
  assert.equal(result.nextCalled, false);
});

test("legacy dashboard routes remain available to Bot A when no other account is requested", () => {
  const result = invoke({
    path: "/api/dashboard/groups",
    query: {},
    body: {},
    get() { return undefined; },
  });
  assert.equal(result.nextCalled, true);
  assert.equal(result.headers["X-Dashboard-Account-Scope"], "primary-only");
});

test("account-scoped Bot B endpoints bypass the legacy primary-only guard", () => {
  const result = invoke({
    path: "/api/dashboard/accounts/bot-b-42/groups",
    query: {},
    body: {},
    get() { return undefined; },
  });
  assert.equal(result.nextCalled, true);
  assert.deepEqual(result.headers, {});
});

test("legacy endpoints reject Bot B scope supplied in query or body", () => {
  for (const req of [
    { path: "/api/dashboard/setnn/single", query: { accountId: "b-2" }, body: {}, get() { return undefined; } },
    { path: "/api/dashboard/groups/123456789/ban", query: {}, body: { account_id: "b-2" }, get() { return undefined; } },
  ]) {
    const result = invoke(req);
    assert.equal(result.statusCode, 409);
    assert.equal(result.payload.code, "LEGACY_ROUTE_PRIMARY_ONLY");
  }
});


test("database and AI settings endpoints are not mislabeled as Messenger-primary routes", () => {
  for (const path of ["/api/dashboard/database/overview", "/api/dashboard/ai-settings", "/api/dashboard/accounts", "/api/dashboard/accounts/b-2/groups"]) {
    const result = invoke({ path, query: { accountId: "b-2" }, body: {}, get() { return undefined; } });
    assert.equal(result.nextCalled, true);
    assert.deepEqual(result.headers, {});
  }
});
