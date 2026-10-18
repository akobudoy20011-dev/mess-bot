"use strict";

// Per-thread outbound game-send guard. It serializes game messages, spaces them
// out, and rejects excess pending sends rather than letting spam build a flood.
function createGameSendQueue(options = {}) {
  const configuredInterval = Number(options.intervalMs ?? process.env.ECLIPSE_GAME_SEND_INTERVAL_MS ?? 700);
  const intervalMs = Number.isFinite(configuredInterval) ? Math.max(0, Math.min(10_000, configuredInterval)) : 700;
  const maxPending = Math.max(1, Math.min(50, Number(options.maxPendingPerThread) || 4));
  const maxThreads = Math.max(1, Math.min(5000, Number(options.maxThreads) || 1000));
  const idleTtlMs = Math.max(60_000, Number(options.idleTtlMs) || 5 * 60_000);
  const now = typeof options.now === "function" ? options.now : Date.now;
  const sleep = typeof options.sleep === "function"
    ? options.sleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const threads = new Map();

  function pruneIdle() {
    const cutoff = now() - idleTtlMs;
    for (const [id, state] of threads) {
      if (state.pending === 0 && state.lastTouchedAt < cutoff) threads.delete(id);
    }
  }

  function enqueue(threadID, send) {
    const id = String(threadID || "").trim();
    if (!id || typeof send !== "function") {
      return Promise.reject(Object.assign(new Error("A thread ID and send function are required."), { code: "GAME_QUEUE_INVALID_JOB" }));
    }

    pruneIdle();
    let state = threads.get(id);
    if (!state) {
      if (threads.size >= maxThreads) {
        return Promise.reject(Object.assign(new Error("Game send queue has reached its thread limit."), { code: "GAME_QUEUE_FULL" }));
      }
      state = { tail: Promise.resolve(), pending: 0, lastCompletedAt: 0, lastTouchedAt: now() };
      threads.set(id, state);
    }
    if (state.pending >= maxPending) {
      return Promise.reject(Object.assign(new Error("Game send queue is full for this group."), { code: "GAME_QUEUE_FULL" }));
    }

    state.pending += 1;
    state.lastTouchedAt = now();
    const job = state.tail.catch(() => {}).then(async () => {
      const waitMs = state.lastCompletedAt
        ? Math.max(0, state.lastCompletedAt + intervalMs - now())
        : 0;
      if (waitMs > 0) await sleep(waitMs);
      try {
        return await send();
      } finally {
        state.lastCompletedAt = now();
        state.lastTouchedAt = now();
        state.pending -= 1;
      }
    });
    state.tail = job.catch(() => {});
    return job;
  }

  return {
    enqueue,
    getStatus(threadID) {
      const state = threads.get(String(threadID || "").trim());
      return state ? { pending: state.pending, intervalMs } : { pending: 0, intervalMs };
    },
  };
}

const gameSendQueue = createGameSendQueue();
module.exports = { createGameSendQueue, gameSendQueue };
