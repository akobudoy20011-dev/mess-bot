"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseCookies, safeEqual, createDashboardAccessRoutes } = require("../dashboardAccessRoutes");
const { createDashboardAccess, verifyPassword } = require("../dashboardAccess");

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

test("owner bootstrap creates the first owner with a hashed Passkey only", async () => {
  const calls = [];
  const access = createDashboardAccess({
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rows: [{ id: 1, email: params[0], role: "owner", status: "active" }], rowCount: 1 };
    },
  });
  const passkey = "owner-passkey-manually-entered-2026";
  const owner = await access.bootstrapOwner({ passkey });
  assert.equal(owner.role, "owner");
  assert.equal(owner.id, 1);
  assert.equal(owner.secretCode, undefined);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /WHERE NOT EXISTS/);
  assert.match(calls[0].sql, /secret_code_hash, role, status\) SELECT \$1, \$2, \$3, \$4, NULL/);
  assert.equal(calls[0].params.length, 4);
  assert.match(calls[0].params[1], /^scrypt\$16384\$8\$1\$/);
  assert.match(calls[0].params[3], /^scrypt\$16384\$8\$1\$/);
});

test("owner setup resets the existing owner's Passkey and clears legacy Secret Code data", async () => {
  let storedPasskeyHash = "";
  let updateSql = "";
  const access = createDashboardAccess({
    query: async (sql, params) => {
      if (/SELECT id FROM eclipse_dashboard_accounts WHERE role = 'owner'/.test(sql)) return { rows: [{ id: 1 }], rowCount: 1 };
      if (/WITH updated AS/.test(sql) && /UPDATE eclipse_dashboard_accounts/.test(sql) && /UPDATE eclipse_dashboard_sessions/.test(sql)) {
        updateSql = sql;
        storedPasskeyHash = params[4];
        return { rows: [{ id: 1, email: "owner@local.invalid", role: "owner", status: "active" }], rowCount: 1 };
      }
      throw new Error("Unexpected query: " + sql);
    },
  });
  const passkey = "owner-passkey-manually-entered-2026";
  const owner = await access.setupOwnerCredentials({ passkey });
  assert.equal(owner.role, "owner");
  assert.equal(owner.secretCode, undefined);
  assert.match(updateSql, /secret_code_hash = NULL/);
  assert.match(updateSql, /UPDATE eclipse_dashboard_sessions[\s\S]*revoked_at = NOW\(\)/);
  assert.equal(await verifyPassword(passkey, storedPasskeyHash), true);
  assert.equal(await verifyPassword("incorrect-passkey", storedPasskeyHash), false);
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


function fakeResponse() {
  return {
    statusCode: 200,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function fakeApp() {
  return { use() {}, post() {}, get() {}, patch() {}, delete() {} };
}

test("friend route policy allows Viewer reads but denies mutations", async () => {
  const previousOrigin = process.env.ECLIPSE_DASHBOARD_ORIGIN;
  process.env.ECLIPSE_DASHBOARD_ORIGIN = "https://dashboard.example";
  try {
    const db = {
      query: async sql => {
        if (/SELECT a\.id, a\.email, a\.role, a\.status, s\.id AS session_id/.test(sql)) {
          return { rows: [{ id: 7, email: "viewer@example.com", role: "viewer", status: "active", session_id: 9 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      },
    };
    const routes = createDashboardAccessRoutes({ app: fakeApp(), db, legacyAuth: (_req, res) => res.status(401).json({ ok: false }) });
    const req = { method: "GET", path: "/api/dashboard/status", headers: { cookie: "eclipse_dashboard_session=" + "a".repeat(43) } };
    const res = fakeResponse();
    let continued = false;
    await routes.authorizeExistingRoute(req, res, () => { continued = true; });
    assert.equal(continued, true);
    assert.equal(req.dashboardAccount.role, "viewer");

    const mutationReq = { method: "POST", path: "/api/dashboard/bot/stop", headers: { cookie: "eclipse_dashboard_session=" + "a".repeat(43) } };
    const mutationRes = fakeResponse();
    let mutationContinued = false;
    await routes.authorizeExistingRoute(mutationReq, mutationRes, () => { mutationContinued = true; });
    assert.equal(mutationContinued, false);
    assert.equal(mutationRes.statusCode, 403);
  } finally {
    if (previousOrigin === undefined) delete process.env.ECLIPSE_DASHBOARD_ORIGIN;
    else process.env.ECLIPSE_DASHBOARD_ORIGIN = previousOrigin;
  }
});

test("normal dashboard routes delegate shared-key authentication to dashboardSecurity", async () => {
  let legacyAuthCalled = false;
  const routes = createDashboardAccessRoutes({
    app: fakeApp(),
    db: { query: async () => ({ rows: [], rowCount: 0 }) },
    legacyAuth: (_req, _res, next) => { legacyAuthCalled = true; return next(); },
  });
  await routes.schemaReady;
  const req = { method: "GET", path: "/api/dashboard/status", headers: { "x-eclipse-dashboard-key": "legacy-shared-key" } };
  const res = fakeResponse();
  let continued = false;
  await routes.authorizeExistingRoute(req, res, () => { continued = true; });
  assert.equal(continued, true);
  assert.equal(legacyAuthCalled, true);
  assert.equal(req.dashboardAccount.role, "owner");
  assert.equal(req.dashboardAccount.authMethod, "legacy-key");
});

test("normal dashboard routes accept a valid Bearer account session", async () => {
  const routes = createDashboardAccessRoutes({
    app: fakeApp(),
    db: {
      query: async sql => {
        if (/SELECT a\.id, a\.email, a\.role, a\.status, s\.id AS session_id/.test(sql)) {
          return { rows: [{ id: 11, email: "owner@local.invalid", role: "owner", status: "active", session_id: 22 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      },
    },
  });
  await routes.schemaReady;
  const req = { method: "GET", path: "/api/dashboard/status", headers: { authorization: "Bearer " + "z".repeat(43) } };
  const res = fakeResponse();
  let continued = false;
  await routes.authorizeExistingRoute(req, res, () => { continued = true; });
  assert.equal(continued, true);
  assert.equal(req.dashboardAccount.id, 11);
});

test("Operator mutations require an allowed Origin and matching CSRF token", async () => {
  const previousOrigin = process.env.ECLIPSE_DASHBOARD_ORIGIN;
  process.env.ECLIPSE_DASHBOARD_ORIGIN = "https://dashboard.example";
  try {
    const db = {
      query: async sql => {
        if (/SELECT a\.id, a\.email, a\.role, a\.status, s\.id AS session_id/.test(sql)) {
          return { rows: [{ id: 8, email: "operator@example.com", role: "operator", status: "active", session_id: 10 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      },
    };
    const routes = createDashboardAccessRoutes({ app: fakeApp(), db, legacyAuth: (_req, res) => res.status(401).json({ ok: false }) });
    const token = "c".repeat(43);
    const req = {
      method: "POST",
      path: "/api/dashboard/bot/stop",
      headers: {
        origin: "https://dashboard.example",
        cookie: "eclipse_dashboard_session=" + "b".repeat(43) + "; eclipse_dashboard_csrf=" + token,
        "x-eclipse-csrf-token": token,
      },
    };
    const res = fakeResponse();
    let continued = false;
    await routes.authorizeExistingRoute(req, res, () => { continued = true; });
    assert.equal(continued, true);

    const badOriginReq = { ...req, headers: { ...req.headers, origin: "https://evil.example" } };
    const badOriginRes = fakeResponse();
    await routes.authorizeExistingRoute(badOriginReq, badOriginRes, () => {});
    assert.equal(badOriginRes.statusCode, 403);
  } finally {
    if (previousOrigin === undefined) delete process.env.ECLIPSE_DASHBOARD_ORIGIN;
    else process.env.ECLIPSE_DASHBOARD_ORIGIN = previousOrigin;
  }
});


test("Bearer mutations still require an allowlisted Origin", async () => {
  const previousOrigin = process.env.ECLIPSE_DASHBOARD_ORIGIN;
  process.env.ECLIPSE_DASHBOARD_ORIGIN = "https://dashboard.example/";
  try {
    const routes = createDashboardAccessRoutes({
      app: fakeApp(),
      db: {
        query: async sql => {
          if (/SELECT a\.id, a\.email, a\.role, a\.status, s\.id AS session_id/.test(sql)) {
            return { rows: [{ id: 12, email: "operator@example.com", role: "operator", status: "active", session_id: 23 }], rowCount: 1 };
          }
          return { rows: [], rowCount: 1 };
        },
      },
    });
    await routes.schemaReady;
    const headers = { authorization: "Bearer " + "q".repeat(43), origin: "https://dashboard.example" };
    const allowedReq = { method: "POST", path: "/api/dashboard/bot/stop", headers };
    const allowedRes = fakeResponse();
    let continued = false;
    await routes.authorizeExistingRoute(allowedReq, allowedRes, () => { continued = true; });
    assert.equal(continued, true);

    const deniedReq = { ...allowedReq, headers: { ...headers, origin: "https://attacker.example" } };
    const deniedRes = fakeResponse();
    await routes.authorizeExistingRoute(deniedReq, deniedRes, () => {});
    assert.equal(deniedRes.statusCode, 403);
  } finally {
    if (previousOrigin === undefined) delete process.env.ECLIPSE_DASHBOARD_ORIGIN;
    else process.env.ECLIPSE_DASHBOARD_ORIGIN = previousOrigin;
  }
});

test("only owners can list invitations and invitation listings never expose token hashes", async () => {
  const calls = [];
  const access = createDashboardAccess({
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rows: [{ id: 4, role: "viewer", status: "pending", expires_at: "2026-11-08T12:00:00Z" }], rowCount: 1 };
    },
    now: () => Date.parse("2026-11-07T12:00:00Z"),
  });
  await assert.rejects(
    () => access.listInvitations({ id: 2, role: "operator", status: "active" }),
    error => error.code === "OWNER_REQUIRED"
  );
  const invitations = await access.listInvitations({ id: 1, role: "owner", status: "active" });
  assert.equal(invitations[0].status, "pending");
  assert.doesNotMatch(calls[0].sql, /token_hash/i);
  assert.equal(calls[0].params[0], Date.parse("2026-11-07T12:00:00Z"));
});

test("invitation revocation is owner-only and only revokes unused invitations", async () => {
  const calls = [];
  const access = createDashboardAccess({
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rows: [{ id: 5, role: "operator", revoked_at: "2026-11-07T12:00:00Z" }], rowCount: 1 };
    },
    now: () => Date.parse("2026-11-07T12:00:00Z"),
  });
  await assert.rejects(
    () => access.revokeInvitation({ id: 2, role: "viewer", status: "active" }, 5),
    error => error.code === "OWNER_REQUIRED"
  );
  const revoked = await access.revokeInvitation({ id: 1, role: "owner", status: "active" }, "5");
  assert.equal(revoked.status, "revoked");
  assert.match(calls[0].sql, /redeemed_at IS NULL AND revoked_at IS NULL/);
  assert.deepEqual(calls[0].params, [5, Date.parse("2026-11-07T12:00:00Z")]);
});

test("revoked invitations cannot be redeemed", async () => {
  let redemptionSql = "";
  const access = createDashboardAccess({
    query: async sql => {
      redemptionSql = sql;
      return { rows: [], rowCount: 0 };
    },
  });
  await assert.rejects(
    () => access.redeemInvitation({
      token: "x".repeat(48),
      passkey: "friend-passkey-manually-entered-2026",
    }),
    error => error.code === "INVITATION_INVALID"
  );
  assert.match(redemptionSql, /revoked_at IS NULL/);
});


test("Troll Control profile management is owner-only while catalogue and status remain safe reads", async () => {
  const previousOrigin = process.env.ECLIPSE_DASHBOARD_ORIGIN;
  process.env.ECLIPSE_DASHBOARD_ORIGIN = "https://dashboard.example";
  let role = "operator";
  try {
    const db = {
      query: async sql => {
        if (/SELECT a\.id, a\.email, a\.role, a\.status, s\.id AS session_id/.test(sql)) {
          return { rows: [{ id: 7, email: "operator@example.com", role, status: "active", session_id: 9 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      },
    };
    const routes = createDashboardAccessRoutes({ app: fakeApp(), db, legacyAuth: (_req, res) => res.status(401).json({ ok: false }) });
    const makeRequest = (method, path) => ({
      method, path,
      headers: {
        origin: "https://dashboard.example",
        authorization: "Bearer " + "a".repeat(43),
        cookie: "eclipse_dashboard_session=" + "a".repeat(43),
      },
    });

    for (const [method, path] of [
      ["GET", "/api/dashboard/troll-control/profiles"],
      ["PUT", "/api/dashboard/troll-control/profiles/123"],
      ["POST", "/api/dashboard/troll-control/profiles/123/apply"],
      ["POST", "/api/dashboard/troll-control/profiles/123/rollback"],
      ["PUT", "/api/dashboard/zenith/story"],
      ["POST", "/api/dashboard/zenith/story/publish"],
    ]) {
      const res = fakeResponse();
      let continued = false;
      await routes.authorizeExistingRoute(makeRequest(method, path), res, () => { continued = true; });
      assert.equal(continued, false, method + " " + path + " must be owner-only");
      assert.equal(res.statusCode, 403);
    }

    for (const path of ["/api/dashboard/troll-control/catalog", "/api/dashboard/troll-control/status", "/api/dashboard/zenith/story"]) {
      const res = fakeResponse();
      let continued = false;
      await routes.authorizeExistingRoute(makeRequest("GET", path), res, () => { continued = true; });
      assert.equal(continued, true, path + " should be available as a safe read");
    }

    role = "owner";
    for (const [method, path] of [
      ["GET", "/api/dashboard/troll-control/profiles"],
      ["PUT", "/api/dashboard/troll-control/profiles/123"],
      ["POST", "/api/dashboard/troll-control/profiles/123/apply"],
      ["POST", "/api/dashboard/troll-control/profiles/123/rollback"],
    ]) {
      const res = fakeResponse();
      let continued = false;
      await routes.authorizeExistingRoute(makeRequest(method, path), res, () => { continued = true; });
      assert.equal(continued, true, "owner should be allowed: " + method + " " + path);
    }
  } finally {
    if (previousOrigin === undefined) delete process.env.ECLIPSE_DASHBOARD_ORIGIN;
    else process.env.ECLIPSE_DASHBOARD_ORIGIN = previousOrigin;
  }
});
