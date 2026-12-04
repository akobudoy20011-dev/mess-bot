"use strict";

/**
 * Owns delayed Jaiden cooldown replies. The callback is injected so the timer
 * lifecycle can be tested without loading the Messenger application entrypoint.
 */
function createJaidenCooldownRuntime(options = {}) {
  const accept = options.accept;
  const setTimeoutFn = options.setTimeoutFn || setTimeout;
  const clearTimeoutFn = options.clearTimeoutFn || clearTimeout;
  if (typeof accept !== "function") throw new TypeError("accept must be a function");
  if (typeof setTimeoutFn !== "function" || typeof clearTimeoutFn !== "function") {
    throw new TypeError("Timer functions are required");
  }

  const states = new Map();
  let paused = false;
  let generation = 0;

  function schedule(threadID, targetID, job, settings = {}) {
    const threadKey = String(threadID || "").trim();
    const targetKey = String(targetID || "").trim();
    if (paused || !threadKey || !targetKey || !job) return false;

    const key = threadKey + ":" + targetKey;
    const interval = Math.max(3, Math.min(120, Number(settings.interval_seconds) || 3)) * 1000;
    const mode = ["extend", "queue", "ignore"].includes(settings.cooldown_mode)
      ? settings.cooldown_mode
      : "extend";

    let state = states.get(key);
    if (!state) {
      state = { timer: null, latest: null, queue: [] };
      states.set(key, state);
    }
    if (mode === "ignore" && state.timer) return true;

    state.latest = job;
    if (state.timer) clearTimeoutFn(state.timer);
    const scheduledGeneration = generation;
    state.timer = setTimeoutFn(() => {
      state.timer = null;
      if (paused || scheduledGeneration !== generation || states.get(key) !== state) return;
      const latest = state.latest;
      state.latest = null;
      if (latest) accept(threadKey, latest);
      if (!state.queue.length && states.get(key) === state) states.delete(key);
    }, interval);
    if (state.timer && typeof state.timer.unref === "function") state.timer.unref();
    return true;
  }

  function clear(threadID) {
    const prefix = String(threadID || "").trim() + ":";
    let cleared = 0;
    for (const [key, state] of states) {
      if (!key.startsWith(prefix)) continue;
      if (state.timer) clearTimeoutFn(state.timer);
      state.timer = null;
      state.latest = null;
      state.queue.length = 0;
      states.delete(key);
      cleared += 1;
    }
    return cleared;
  }

  function start() {
    if (!paused) return { started: true, alreadyRunning: true };
    paused = false;
    generation += 1;
    return { started: true, alreadyRunning: false };
  }

  function stop() {
    if (paused) return;
    paused = true;
    generation += 1;
    for (const state of states.values()) {
      if (state.timer) clearTimeoutFn(state.timer);
      state.timer = null;
      state.latest = null;
      state.queue.length = 0;
    }
    states.clear();
  }

  return Object.freeze({
    schedule,
    clear,
    start,
    stop,
    getStatus: () => Object.freeze({ running: !paused, pendingThreads: states.size }),
  });
}

module.exports = { createJaidenCooldownRuntime };
