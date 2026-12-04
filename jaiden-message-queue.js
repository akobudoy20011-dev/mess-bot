"use strict";

// Dedicated FIFO for dashboard-selected Jaiden replies.
// Jobs are never coalesced, replaced, or passed through a burst decision window.
function createJaidenMessageQueue(options = {}) {
  const send = options.send;
  const maxQueuePerThread = Math.max(1, Number(options.maxQueuePerThread) || 1000);
  const retryDelays = Array.isArray(options.retryDelays)
    ? options.retryDelays.filter((n) => Number.isFinite(n) && n >= 0).slice(0, 3)
    : [500, 1500];
  const queues = new Map();
  const pendingWaits = new Set();
  let stopped = false;
  let lifecycleGeneration = 0;

  function wait(ms, generation) {
    return new Promise((resolve) => {
      const pending = { timer: null, resolve: null };
      const finish = () => {
        pendingWaits.delete(pending);
        resolve();
      };
      pending.resolve = finish;
      pending.timer = setTimeout(finish, ms);
      pendingWaits.add(pending);
      if (typeof pending.timer.unref === "function") pending.timer.unref();
    });
  }

  async function drain(threadKey, state, generation = lifecycleGeneration) {
    if (state.running || stopped || generation !== lifecycleGeneration) return;
    state.running = true;
    try {
      while (!stopped && generation === lifecycleGeneration && state.jobs.length) {
        const item = state.jobs[0];
        const gap = Math.max(0, item.intervalMs - (Date.now() - state.lastStartedAt));
        if (gap) await wait(gap, generation);
        if (stopped || generation !== lifecycleGeneration) break;
        let completed = false;
        let thrownRetries = 0;
        while (!stopped && generation === lifecycleGeneration && !completed) {
          state.lastStartedAt = Date.now();
          try {
            const result = await send(item.job);
            if (stopped || generation !== lifecycleGeneration) break;
            // A plain false is ambiguous and must not be retried: the remote
            // service may have accepted the message before the local timeout.
            if (result === false) {
              item.resolve({ accepted: true, sent: false, attempts: thrownRetries + 1, outcome: "send-failed-or-unknown" });
              completed = true;
            } else if (result && typeof result === "object" && result.sent === false) {
              if (result.retryable === true && thrownRetries < retryDelays.length) {
                const delay = retryDelays[thrownRetries++];
                console.warn("[JAIDEN QUEUE] Confirmed send rejection; retrying in " + delay + "ms (attempt " + (thrownRetries + 1) + "/" + (retryDelays.length + 1) + ").");
                await wait(delay, generation);
              } else {
                item.resolve({
                  accepted: true,
                  sent: false,
                  attempts: thrownRetries + 1,
                  outcome: result.outcome || (result.retryable ? "send-failed-after-retries" : "send-failed-or-unknown"),
                  errorCode: result.code || null,
                  errorMessage: result.message || null,
                });
                completed = true;
              }
            } else {
              item.resolve({ accepted: true, sent: true, attempts: thrownRetries + 1 });
              completed = true;
            }
          } catch (error) {
            if (stopped || generation !== lifecycleGeneration) break;
            if (thrownRetries >= retryDelays.length) {
              item.resolve({ accepted: true, sent: false, attempts: thrownRetries + 1, outcome: "processor-error" });
              console.error("[JAIDEN QUEUE] Job failed after bounded retries:", error?.message || error);
              completed = true;
            } else {
              const delay = retryDelays[thrownRetries++];
              await wait(delay, generation);
            }
          }
        }
        if (state.jobs[0] === item) state.jobs.shift();
      }
    } finally {
      state.running = false;
      if (queues.get(threadKey) === state && !state.jobs.length) queues.delete(threadKey);
      else if (queues.get(threadKey) === state && !stopped && generation === lifecycleGeneration) {
        setImmediate(() => drain(threadKey, state, generation));
      }
    }
  }

  function enqueue(threadID, job, intervalMs = 3000) {
    const threadKey = String(threadID || "").trim();
    if (stopped || !threadKey || !job || !job.api || !job.message || typeof send !== "function")
      return Promise.resolve({ accepted: false, sent: false, outcome: "invalid-or-stopped" });
    let state = queues.get(threadKey);
    if (!state) { state = { jobs: [], running: false, lastStartedAt: 0 }; queues.set(threadKey, state); }
    if (state.jobs.length >= maxQueuePerThread) {
      console.error("[JAIDEN QUEUE] Queue full for thread " + threadKey + "; message was not accepted.");
      return Promise.resolve({ accepted: false, sent: false, outcome: "queue-full" });
    }
    const requestedInterval = Number(intervalMs);
    const safeInterval = Number.isFinite(requestedInterval) ? Math.max(0, Math.min(120000, requestedInterval)) : 3000;
    const result = new Promise((resolve) => state.jobs.push({ job: { ...job }, intervalMs: safeInterval, resolve }));
    drain(threadKey, state, lifecycleGeneration);
    return result;
  }

  function clear(threadID) {
    const prefix = threadID == null ? null : String(threadID || "").trim();
    let cleared = 0;
    for (const [key, state] of queues) {
      if (prefix !== null && key !== prefix && !key.startsWith(prefix + ":")) continue;
      for (const item of state.jobs) { item.resolve({ accepted: false, sent: false, outcome: "cleared" }); cleared++; }
      state.jobs.length = 0;
      if (!state.running) queues.delete(key);
    }
    return cleared;
  }

  function stats(threadID) {
    const state = queues.get(String(threadID || "").trim());
    return { pending: state ? state.jobs.length : 0, running: Boolean(state?.running) };
  }

  function start() {
    if (!stopped) return { started: true, alreadyRunning: true };
    stopped = false;
    lifecycleGeneration += 1;
    return { started: true, alreadyRunning: false };
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    lifecycleGeneration += 1;
    for (const pending of [...pendingWaits]) {
      clearTimeout(pending.timer);
      pending.resolve();
    }
    for (const state of queues.values()) {
      for (const item of state.jobs) {
        item.resolve({ accepted: false, sent: false, outcome: "stopped" });
      }
      state.jobs.length = 0;
    }
    // Detach running states too: their send promises cannot be cancelled, but
    // their old drain generation must never consume jobs added after restart.
    queues.clear();
  }

  return { enqueue, clear, stats, start, stop, getStatus: () => ({
    running: !stopped,
    queuedThreads: queues.size,
    pendingWaits: pendingWaits.size,
  }) };
}

module.exports = { createJaidenMessageQueue };
