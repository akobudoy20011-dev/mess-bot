"use strict";

// Fair, account-local scheduler for outgoing Banat messages.
// Each thread gets one turn per round; slow sends hold the worker until settled.
function createBanatSendQueue(options = {}) {
  const configuredInterval = Number(options.intervalMs ?? process.env.ECLIPSE_BANAT_GROUP_SEND_INTERVAL_MS ?? 4000);
  const intervalMs = Number.isFinite(configuredInterval) && configuredInterval >= 0
    ? Math.min(60_000, configuredInterval)
    : 4000;
  const maxPendingPerThread = Math.max(1, Math.min(500, Number(options.maxPendingPerThread) || 100));
  const maxThreads = Math.max(1, Math.min(2000, Number(options.maxThreads) || 1000));
  const clock = typeof options.now === "function" ? options.now : Date.now;
  const sleep = typeof options.sleep === "function"
    ? options.sleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const queues = new Map();
  const order = [];
  let processing = false;
  let pumpScheduled = false;
  let lastCompletedAt = 0;
  let hasCompletedSend = false;

  function enqueue(threadID, send) {
    const thread = String(threadID || "").trim();
    if (!thread || typeof send !== "function") {
      return Promise.reject(Object.assign(new Error("A thread ID and send function are required."), { code: "BANAT_QUEUE_INVALID_JOB" }));
    }

    let queue = queues.get(thread);
    if (!queue) {
      if (queues.size >= maxThreads) {
        return Promise.reject(Object.assign(new Error("Banat send queue has reached its thread limit."), { code: "BANAT_QUEUE_FULL" }));
      }
      queue = [];
      queues.set(thread, queue);
      order.push(thread);
    }
    if (queue.length >= maxPendingPerThread) {
      return Promise.reject(Object.assign(new Error("Banat send queue is full for this group."), { code: "BANAT_QUEUE_FULL" }));
    }

    const promise = new Promise((resolve, reject) => queue.push({ send, resolve, reject }));
    if (!pumpScheduled && !processing) {
      pumpScheduled = true;
      queueMicrotask(() => {
        pumpScheduled = false;
        pump();
      });
    }
    return promise;
  }

  async function pump() {
    if (processing) return;
    processing = true;
    try {
      while (order.length) {
        const thread = order.shift();
        const queue = queues.get(thread);
        if (!queue || !queue.length) {
          queues.delete(thread);
          continue;
        }

        const job = queue.shift();

        const waitMs = hasCompletedSend
          ? Math.max(0, lastCompletedAt + intervalMs - clock())
          : 0;
        if (waitMs > 0) await sleep(waitMs);

        try {
          const result = await job.send();
          job.resolve(result);
        } catch (error) {
          job.reject(error);
        } finally {
          lastCompletedAt = clock();
          hasCompletedSend = true;
          const remaining = queues.get(thread);
          if (remaining && remaining.length) order.push(thread);
          else queues.delete(thread);
        }
      }
    } finally {
      processing = false;
      // A job may have arrived between the loop condition and releasing the worker.
      if (order.length) pump();
    }
  }

  return {
    enqueue,
    getStatus() {
      let pending = 0;
      for (const queue of queues.values()) pending += queue.length;
      return { active: processing, groups: queues.size, pending, intervalMs };
    },
    clear(error = Object.assign(new Error("Banat send queue cleared."), { code: "BANAT_QUEUE_CLEARED" })) {
      for (const queue of queues.values()) {
        for (const job of queue) job.reject(error);
      }
      queues.clear();
      order.length = 0;
    },
  };
}

module.exports = { createBanatSendQueue };
