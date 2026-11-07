"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseCookies, safeEqual } = require("../dashboardAccessRoutes");
const { createDashboardAccess } = require("../dashboardAccess");

test("cookie parser handles encoded values and malformed cookies safely", () => {
  const cookies = parseCookies("a=one; eclipse_dashboard_session=abc%2F123; broken=%E0%A4%A");
  assert.equal(cookies.a, "one");
  assert.equal(cookies.eclipse_dashboard_session, "abc/123");
  assert.equal(cookies.broken, undefined);
});

test("CSRF comparison is constant-time for equal-length values and rejects missing values", () => {
  assert.equal(safeEqual("same-token", "same-token"), true);
  assert.equal(safeEqual("same-token", "other-token"), false);
  assert.equal(safeEqual("", ""), false);
  assert.equal(safeEqual("short", "longer"), false);
});

test("owner bootstrap creates only the first owner and persists a password hash", async () => {
  const calls = [];
  const access = createDashboardAccess({
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rows: [{ id: 1, email: params[0], role: "owner", status: "active" }], rowCount: 1 };
    },
  });
  const owner = await access.bootstrapOwner({ email: "OWNER@example.com", password: "a sufficiently long passphrase" });
  assert.equal(owner.role, "owner");
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /WHERE NOT EXISTS/);
  assert.notEqual(calls[0].params[1], "a sufficiently long passphrase");
});

test("only owners can list or update friend accounts; owner role cannot be assigned", async () => {
  const calls = [];
  const access = createDashboardAccess({
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rows: [{ id: 2, email: "friend@example.com", role: "operator", status: "active" }], rowCount: 1 };
    },
  });
  await assert.rejects(
    () => access.listAccounts({ id: 2, role: "viewer", status: "active" }),
    error => error.code === "OWNER_REQUIRED"
  );
  await assert.rejects(
    () => access.updateAccount({ id: 1, role: "owner", status: "active" }, 2, { role: "owner" }),
    /owner cannot be assigned/
  );
  const changed = await access.updateAccount({ id: 1, role: "owner", status: "active" }, 2, { status: "disabled" });
  assert.equal(changed.status, "active");
  assert.match(calls[0].sql, /UPDATE eclipse_dashboard_accounts/);
});
