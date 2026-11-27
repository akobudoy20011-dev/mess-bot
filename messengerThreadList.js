"use strict";

// One shared gate for every getThreadList caller. Messenger rate limits are
// session-wide, so separate caches in the dashboard, profile guard, and member
// resolver would otherwise still issue overlapping requests.
const sessions = new WeakMap();
const DEFAULT_CACHE_MS = 60_000;
const DEFAULT_COOLDOWN_MS = 30_000;
const RATE_LIMIT_COOLDOWN_MS = 5 * 60_000;

function describeError(value, seen = new Set(), depth = 0) {
  if (value == null || depth > 5) return "";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (typeof value !== "object" || seen.has(value)) return "";
  seen.add(value);
  const parts = [];
  for (const key of ["message", "error", "errorDescription", "errorSummary", "errorCode", "code", "cause", "data", "response"]) {
    try {
      if (value[key] != null) parts.push(key + " " + describeError(value[key], seen, depth + 1));
    } catch {}
  }
  try {
    for (const [key, item] of Object.entries(value)) {
      if (!["message", "error", "errorDescription", "errorSummary", "errorCode", "code", "cause", "data", "response"].includes(key)) {
        parts.push(key + " " + describeError(item, seen, depth + 1));
      }
    }
  } catch {}
  try { parts.push(JSON.stringify(value)); } catch {}
  return parts.join(" ");
}

function isRateLimit(error) {
  const description = describeError(error);
  return /\b1675004\b|rate[\s_-]*limit|too many requests/i.test(description);
}

const loggedOpaqueErrors = new WeakSet();

function readSafeErrorField(error, key, maxLength = 300) {
  try {
    const value = error?.[key];
    if (typeof value === "string" || typeof value === "number") {
      return String(value).slice(0, maxLength);
    }
  } catch {
    // Third-party error objects may expose throwing property accessors.
  }
  return "";
}

function logOpaqueErrorShape(error) {
  if (!error || typeof error !== "object" || loggedOpaqueErrors.has(error)) return;
  loggedOpaqueErrors.add(error);
  // Never log error properties, messages, serialized payloads, or raw stacks:
  // third-party Messenger errors may contain account and session data.
  const name = (readSafeErrorField(error, "name", 80) || "Error")
    .replace(/[^A-Za-z0-9_]/g, "").slice(0, 40) || "Error";
  console.warn("[THREAD-LIST-GATE] opaque Messenger error type:", name);
}

function getThreadList(api, options = {}) {
  if (!api || (typeof api !== "object" && typeof api !== "function") ||
      typeof api.getThreadList !== "function") {
    return Promise.resolve([]);
  }

  let state = sessions.get(api);
  if (!state) {
    state = { value: null, expiresAt: 0, blockedUntil: 0, promise: null, lastErrorLogAt: 0 };
    sessions.set(api, state);
  }

  const now = Date.now();
  if (Array.isArray(state.value) && now < state.expiresAt) {
    return Promise.resolve(state.value);
  }
  if (state.promise) return state.promise;
  if (now < state.blockedUntil) return Promise.resolve(state.value || []);

  const timeoutMs = Math.max(1000, Math.min(15000, Number(options.timeoutMs) || 8000));
  const cacheMs = Math.max(5000, Math.min(5 * 60_000, Number(options.cacheMs) || DEFAULT_CACHE_MS));
  state.promise = new Promise(resolve => {
    let settled = false;
    let timer;
    const finish = (...args) => {
      let [error, payload] = args;
      // Accept both Node-style (error, value) callbacks and wrappers that
      // return the thread array as their sole callback argument.
      if (args.length === 1 && Array.isArray(error)) {
        payload = error;
        error = null;
      }
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      if (error) {
        logOpaqueErrorShape(error);
        // Log only a fixed diagnostic category and sanitized error class.
        // Raw messages/stacks can contain Messenger identifiers or response data.
        const errorName = (readSafeErrorField(error, "name", 80) || "Error")
          .replace(/[^A-Za-z0-9_]/g, "").slice(0, 40) || "Error";
        const errorCode = readSafeErrorField(error, "code", 80)
          .replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40);
        const errorMessage = readSafeErrorField(error, "message", 300);
        const splitFailure = errorName === "TypeError" &&
          /Cannot read properties of undefined.*split/i.test(errorMessage);
        console.warn("[THREAD-LIST-GATE] failure detail:", JSON.stringify({
          name: errorName, code: errorCode || undefined,
          category: splitFailure ? "undefined_split_parser_failure" : "thread_list_request_failure"
        }));
        const rateLimited = isRateLimit(error);
        state.blockedUntil = Date.now() + (rateLimited ? RATE_LIMIT_COOLDOWN_MS : DEFAULT_COOLDOWN_MS);
        if (Date.now() - state.lastErrorLogAt > 30_000) {
          state.lastErrorLogAt = Date.now();
          console.warn("[THREAD-LIST-GATE] getThreadList failed; cooling down for " +
            Math.round((rateLimited ? RATE_LIMIT_COOLDOWN_MS : DEFAULT_COOLDOWN_MS) / 1000) + "s.");
        }
        resolve(state.value || []);
        return;
      }

      const threads = Array.isArray(payload) ? payload : [];
      if (threads.length) {
        state.value = threads;
        state.expiresAt = Date.now() + cacheMs;
        state.blockedUntil = 0;
        resolve(threads);
      } else {
        state.blockedUntil = Date.now() + DEFAULT_COOLDOWN_MS;
        console.warn("[THREAD-LIST-GATE] Empty thread list returned; holding for 30s.");
        resolve(state.value || []);
      }
    };

    timer = setTimeout(() => finish(new Error("getThreadList timed out")), timeoutMs);
    timer.unref?.();

    try {
      const result = api.getThreadList(1000, null, [], finish);
      if (result && typeof result.then === "function") {
        result.then(value => { if (value != null) finish(null, value); }, error => finish(error));
      } else if (Array.isArray(result)) {
        finish(null, result);
      }
    } catch (error) {
      finish(error);
    }
  }).finally(() => { state.promise = null; });

  return state.promise;
}



// Explicitly invalidate this Messenger session's cached inbox list. If a
// lookup is already in flight, keep its promise so a manual refresh does not
// create a second overlapping getThreadList request.
function clearThreadListCache(api) {
  if (!api || (typeof api !== "object" && typeof api !== "function")) return false;
  const state = sessions.get(api);
  if (!state) return true;
  state.value = null;
  state.expiresAt = 0;
  state.blockedUntil = 0;
  if (!state.promise) sessions.delete(api);
  return true;
}


// Resolve ordinary group metadata from the shared inbox list when the
// per-thread GraphQL endpoint returns an empty/invalid response. This data is
// for display and name resolution only; callers must not use it as fresh
// authorization proof for privileged actions.
async function getThreadFromList(api, threadID, options = {}) {
  const id = String(threadID ?? "").trim();
  if (!/^\d{6,32}$/.test(id)) return null;
  const rows = Array.isArray(options.threadList)
    ? options.threadList
    : await getThreadList(api, options);
  if (!Array.isArray(rows)) return null;
  return rows.find(row =>
    String(row?.threadID ?? row?.threadId ?? row?.thread_id ?? row?.id ?? "").trim() === id
  ) || null;
}

module.exports = { getThreadList, getThreadFromList, clearThreadListCache };
