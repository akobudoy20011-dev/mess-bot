"use strict";

/**
 * Owns low-frequency Messenger-only housekeeping intervals.
 *
 * The callbacks are injected so this module can be tested without loading the
 * side-effectful Messenger application entry point. It deliberately does not
 * own the dashboard, host watchdog, traffic queue, or database lifecycle.
 */
function createMessengerHousekeeping({
  cleanupIncomingEventDedup,
  trafficCleanup,
  hasQueuedTrafficSends,
  trafficStartWorker,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  incomingCleanupIntervalMs = 30_000,
  trafficCleanupIntervalMs = 15_000,
} = {}) {
  for (const [name, callback] of Object.entries({
    cleanupIncomingEventDedup,
    trafficCleanup,
    hasQueuedTrafficSends,
    trafficStartWorker,
  })) {
    if (typeof callback !== "function") {
      throw new TypeError(name + " must be a function");
    }
  }

  if (typeof setIntervalFn !== "function" || typeof clearIntervalFn !== "function") {
    throw new TypeError("Interval scheduler functions are required");
  }

  let incomingCleanupTimer = null;
  let trafficCleanupTimer = null;

  function unref(timer) {
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  function start() {
    if (!incomingCleanupTimer) {
      incomingCleanupTimer = setIntervalFn(
        cleanupIncomingEventDedup,
        incomingCleanupIntervalMs
      );
      unref(incomingCleanupTimer);
    }

    if (!trafficCleanupTimer) {
      try {
        trafficCleanupTimer = setIntervalFn(() => {
          trafficCleanup();
          if (hasQueuedTrafficSends()) trafficStartWorker();
        }, trafficCleanupIntervalMs);
        unref(trafficCleanupTimer);
      } catch (error) {
        if (incomingCleanupTimer) {
          clearIntervalFn(incomingCleanupTimer);
          incomingCleanupTimer = null;
        }
        throw error;
      }
    }

    return getStatus();
  }

  function stop() {
    if (incomingCleanupTimer) {
      clearIntervalFn(incomingCleanupTimer);
      incomingCleanupTimer = null;
    }
    if (trafficCleanupTimer) {
      clearIntervalFn(trafficCleanupTimer);
      trafficCleanupTimer = null;
    }
    return getStatus();
  }

  function getStatus() {
    return Object.freeze({
      running: Boolean(incomingCleanupTimer && trafficCleanupTimer),
      incomingCleanupRunning: Boolean(incomingCleanupTimer),
      trafficCleanupRunning: Boolean(trafficCleanupTimer),
    });
  }

  return Object.freeze({ start, stop, getStatus });
}

module.exports = createMessengerHousekeeping;
