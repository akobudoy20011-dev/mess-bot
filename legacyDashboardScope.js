"use strict";

const PRIMARY_SCOPE_IDS = new Set(["primary", "bot-a", "a"]);

function accountScopeFrom(req) {
  return String(
    req.get?.("x-messenger-account-id") ??
    req.get?.("x-dashboard-account-id") ??
    req.get?.("x-selected-account-id") ??
    req.get?.("x-bot-account-id") ??
    req.query?.accountId ??
    req.query?.account_id ??
    req.body?.accountId ??
    req.body?.account_id ??
    req.body?.settings?.accountId ??
    req.body?.settings?.account_id ??
    ""
  ).trim();
}

/**
 * The pre-multi-account dashboard endpoints are deliberately Bot A-only.
 * Bot B must use /api/dashboard/accounts/:id/... routes, which resolve their
 * API and persisted state through multiAccountManager. If a caller explicitly
 * supplies a non-primary account scope to a legacy endpoint, fail closed
 * instead of silently applying the operation to Bot A.
 */
function primaryOnlyDashboardScope(req, res, next) {
  const path = String(req.path || req.url || "").split("?")[0];
  if (
    !path.startsWith("/api/dashboard/") ||
    path === "/api/dashboard/accounts" ||
    path.startsWith("/api/dashboard/accounts/") ||
    path.startsWith("/api/dashboard/ai-settings") ||
    path.startsWith("/api/dashboard/database/")
  ) {
    return next();
  }

  res.set?.("X-Dashboard-Account-Scope", "primary-only");
  res.set?.("X-Bot-B-Supported", "false");

  const supplied = accountScopeFrom(req);
  if (supplied && !PRIMARY_SCOPE_IDS.has(supplied.toLowerCase())) {
    return res.status(409).json({
      ok: false,
      error: "This legacy dashboard endpoint is restricted to Bot A. Use the account-scoped /api/dashboard/accounts/:id route for Bot B.",
      code: "LEGACY_ROUTE_PRIMARY_ONLY",
      scope: "primary-only",
    });
  }

  return next();
}

module.exports = { primaryOnlyDashboardScope, accountScopeFrom };
