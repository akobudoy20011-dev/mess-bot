"use strict";

// Share one inbox scan per live Messenger API instance. A successful list is
// cached briefly; failed calls are coalesced and backed off to avoid hammering
// Facebook while its thread-list endpoint is rate-limited.
const states = new WeakMap();
const CACHE_MS = 30_000;
const FAILURE_COOLDOWN_MS = 120_000;
const RATE_LIMIT_COOLDOWN_MS = 5 * 60_000;

function stateFor(api) {
  let state = states.get(api);
  if (!state) {
    state = { inFlight: null, cache: null, cachedAt: 0, retryAfter: 0 };
    states.set(api, state);
  }
  return state;
}

function isRateLimit(error) {
  let serialized = "";
  try { serialized = JSON.stringify(error); } catch (_) {}
  const value = [error?.message, error?.errorDescription, error?.errorSummary,
    error?.code, error?.errorCode, error?.error, serialized]
    .map(value => String(value ?? "")).join(" ");
  return /1675004|rate.?limit|too many requests|temporarily blocked|customerror/i.test(value);
}

function getThreadList(api, limit = 1000, timeoutMs = 8000) {
  if (!api || (typeof api !== "object" && typeof api !== "function")) return Promise.resolve([]);
  if (typeof api.getThreadList !== "function") return Promise.resolve([]);
  const state = stateFor(api);
  const now = Date.now();
  const maxRows = Math.max(1, Number(limit) || 1000);
  if (state.cache && now - state.cachedAt < CACHE_MS) return Promise.resolve(state.cache.slice(0, maxRows));
  if (state.inFlight) return state.inFlight.then(rows => rows.slice(0, maxRows));
  if (now < state.retryAfter) return Promise.resolve(state.cache ? state.cache.slice(0, maxRows) : []);

  state.inFlight = new Promise(resolve => {
    let settled = false;
    const timer = setTimeout(() => finish(new Error("getThreadList timed out")), Math.max(1000, Number(timeoutMs) || 8000));
    timer.unref?.();

    function finish(error, rows) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!error && Array.isArray(rows)) {
        state.cache = rows;
        state.cachedAt = Date.now();
        state.retryAfter = 0;
        resolve(rows);
        return;
      }
      state.retryAfter = Date.now() + (isRateLimit(error) ? RATE_LIMIT_COOLDOWN_MS : FAILURE_COOLDOWN_MS);
      const message = String(error?.message || error || "no usable response").slice(0, 160);
      console.warn("[THREAD-LIST] Fetch failed; cooling down before retry:", message);
      resolve([]);
    }

    const callback = (...args) => {
      if (args.length > 1) finish(args[0], args[1]);
      else if (args[0] instanceof Error) finish(args[0]);
      else finish(null, args[0]);
    };
    try {
      const result = api.getThreadList(1000, null, [], callback);
      if (result && typeof result.then === "function") {
        result.then(value => { if (value != null) callback(null, value); }, error => callback(error));
      } else if (Array.isArray(result)) {
        callback(null, result);
      }
    } catch (error) {
      finish(error);
    }
  }).finally(() => { state.inFlight = null; });

  return state.inFlight.then(rows => rows.slice(0, maxRows));
}

module.exports = { getThreadList };
