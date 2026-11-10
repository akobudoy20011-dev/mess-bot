"use strict";

const ENABLED = !/^(false|0|no|off)$/i.test(String(process.env.TYPING_ENABLED || "true"));
const activeStates = new WeakMap();
const REFRESH_MS = 25_000;

function boundedEnvNumber(name, fallback, min, max) {
  const parsed = Number(process.env[name]);
  const value = Number.isFinite(parsed) ? parsed : fallback;
  return Math.min(max, Math.max(min, value));
}

// A typing indicator is UI state, not a delivery guarantee. These bounds
// prevent a malformed caller duration or a missed cleanup path from leaving
// the indicator active indefinitely.
const MAX_TYPE_BEFORE_SEND_MS = boundedEnvNumber(
  "ECLIPSE_MAX_TYPE_BEFORE_SEND_MS",
  30_000,
  0,
  120_000
);
const MAX_TYPING_SESSION_MS = boundedEnvNumber(
  "ECLIPSE_MAX_TYPING_SESSION_MS",
  120_000,
  5_000,
  10 * 60_000
);

function getThreadStates(api) {
  let states = activeStates.get(api);
  if (!states) {
    states = new Map();
    activeStates.set(api, states);
  }
  return states;
}

function requestTyping(api, active, key) {
  try {
    if (typeof api.sendTypingIndicator === "function") {
      let callbackReported = false;
      const callback = (error) => {
        callbackReported = true;
        if (error) {
          console.warn("[BANAT-TYPING] API callback error for thread " + key + ":", error?.message || error);
        }
      };

      // ws3-fca v2+ uses (sendTyping: boolean, threadID, callback).
      const result = api.sendTypingIndicator(Boolean(active), key, callback);
      if (result && typeof result.then === "function") {
        result.catch((error) => {
          if (!callbackReported) {
            console.warn("[BANAT-TYPING] API Promise rejected for thread " + key + ":", error?.message || error);
          }
        });
      }
      return true;
    }

    if (typeof api.sendTyping === "function") {
      api.sendTyping(key, Boolean(active));
      return true;
    }

    console.warn("[BANAT-TYPING] No supported typing-indicator API for thread " + key);
  } catch (error) {
    console.warn("[BANAT-TYPING] Request threw for thread " + key + ":", error?.message || error);
  }
  return false;
}

function clearStateTimers(state) {
  if (state.timer) clearTimeout(state.timer);
  if (state.maxTimer) clearTimeout(state.maxTimer);
  state.timer = null;
  state.maxTimer = null;
}

function startTyping(api, threadID) {
  if (!ENABLED || !api || !threadID) return false;
  const key = String(threadID);
  try {
    const states = getThreadStates(api);
    const existing = states.get(key);
    if (existing && !existing.stopped) return true;

    const state = { timer: null, maxTimer: null, stopped: false };
    states.set(key, state);
    if (!requestTyping(api, true, key)) {
      states.delete(key);
      return false;
    }

    const refresh = () => {
      if (state.stopped || states.get(key) !== state) return;
      if (!requestTyping(api, true, key)) {
        stopTyping(api, key);
        return;
      }
      state.timer = setTimeout(refresh, REFRESH_MS);
      if (state.timer && typeof state.timer.unref === "function") state.timer.unref();
    };

    state.timer = setTimeout(refresh, REFRESH_MS);
    state.maxTimer = setTimeout(() => {
      console.warn("[BANAT-TYPING] Maximum indicator lifetime reached; stopping thread " + key);
      stopTyping(api, key);
    }, MAX_TYPING_SESSION_MS);

    if (state.timer && typeof state.timer.unref === "function") state.timer.unref();
    if (state.maxTimer && typeof state.maxTimer.unref === "function") state.maxTimer.unref();
    return true;
  } catch (error) {
    console.warn("[BANAT-TYPING] Start failed for thread " + key + ":", error?.message || error);
    return false;
  }
}

function stopTyping(api, threadID) {
  if (!api || !threadID) return false;
  const key = String(threadID);
  try {
    const states = activeStates.get(api);
    const state = states?.get(key);
    if (state) {
      state.stopped = true;
      clearStateTimers(state);
      states.delete(key);
      return requestTyping(api, false, key);
    }

    if (typeof api.sendTyping === "function" && typeof api.sendTypingIndicator !== "function") {
      return requestTyping(api, false, key);
    }
    return false;
  } catch (error) {
    console.warn("[BANAT-TYPING] Stop failed for thread " + key + ":", error?.message || error);
    return false;
  }
}

function waitWithSignal(ms, signal) {
  if (signal?.aborted) {
    const error = new Error("Typing wait was cancelled.");
    error.name = "AbortError";
    return Promise.reject(error);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      callback(value);
    };
    const onAbort = () => {
      const error = new Error("Typing wait was cancelled.");
      error.name = "AbortError";
      finish(reject, error);
    };
    const timer = setTimeout(() => finish(resolve), ms);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

async function typeBeforeSend(api, threadID, message, opts = {}, send) {
  if (typeof send !== "function" || opts.signal?.aborted) return false;

  const requestedDuration = Number(opts.ms);
  const duration = Number.isFinite(requestedDuration)
    ? Math.min(MAX_TYPE_BEFORE_SEND_MS, Math.max(0, requestedDuration))
    : 0;

  if (!opts.skip && duration > 0) startTyping(api, threadID);
  try {
    if (!opts.skip && duration > 0) {
      await waitWithSignal(duration, opts.signal);
    }
    if (opts.signal?.aborted) return false;
    return await send();
  } catch (error) {
    if (error?.name === "AbortError") return false;
    throw error;
  } finally {
    stopTyping(api, threadID);
  }
}

module.exports = { typeBeforeSend, startTyping, stopTyping };
