"use strict";

const DEFAULT_LOGIN_RETRY_CAP_MS = 5 * 60_000;
const DEFAULT_RATE_LIMIT_RETRY_BASE_MS = 2 * 60_000;
const MAX_RATE_LIMIT_RETRY_MS = 15 * 60_000;
const TRANSIENT_LISTENER_RETRY_MS = 30_000;

function toFiniteNumber(value, fallback) {
  try {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  } catch {
    return fallback;
  }
}

function classifyListenerError(value) {
  let text = "";
  try {
    const safeParts = [];
    for (const key of ["message", "errorSummary", "errorDescription", "error_user_title", "error_user_msg"]) {
      const field = value && typeof value === "object" ? value[key] : undefined;
      if (typeof field === "string") safeParts.push(field.slice(0, 500));
    }
    try { safeParts.push(JSON.stringify(value).slice(0, 3000)); } catch {}
    text = [String(value ?? ""), ...safeParts].join(" ");
  } catch {
    // Third-party errors may have hostile accessors or coercion hooks.
  }
  const temporaryBlocked = /(?:you'?re|you are) temporarily blocked|temporarily blocked from using (?:this|the) feature|misusing this feature by going too fast|blockedAction\s*[:=]\s*true/i.test(text);
  return {
    ...(temporaryBlocked ? { temporaryBlocked: true } : {}),
    authRejected: /checkpoint|two.factor|2fa|invalid cookie|cookie.*(?:invalid|expired|rejected)|session.*(?:expired|invalid|rejected)|not logged in|login required|authentication failed|account disabled|confirm your identity|facebook blocked the login|error retrieving user.?id/i.test(text),
    rateLimited: /1675004|rate.?limit|too many requests/i.test(text),
  };
}

function getListenerRecoveryDelayMs(options = {}) {
  let rateLimited = false;
  let failureCount = 1;
  try {
    rateLimited = Boolean(options?.rateLimited);
    failureCount = options?.failureCount ?? 1;
  } catch {
    return TRANSIENT_LISTENER_RETRY_MS;
  }
  if (!rateLimited) return TRANSIENT_LISTENER_RETRY_MS;
  const count = Math.max(1, Math.floor(toFiniteNumber(failureCount, 1)));
  const exponent = Math.min(count - 1, 3);
  return Math.min(
    MAX_RATE_LIMIT_RETRY_MS,
    DEFAULT_RATE_LIMIT_RETRY_BASE_MS * (2 ** exponent)
  );
}

function getLoginRetryDelayMs(attempt, maxDelayMs = DEFAULT_LOGIN_RETRY_CAP_MS) {
  const safeAttempt = Math.max(1, Math.floor(toFiniteNumber(attempt, 1)));
  const parsedCap = toFiniteNumber(maxDelayMs, DEFAULT_LOGIN_RETRY_CAP_MS);
  const safeCap = parsedCap > 0 ? parsedCap : DEFAULT_LOGIN_RETRY_CAP_MS;
  return Math.min(2 ** Math.min(safeAttempt, 30) * 1000, safeCap);
}

module.exports = {
  classifyListenerError,
  getListenerRecoveryDelayMs,
  getLoginRetryDelayMs,
};
