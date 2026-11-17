"use strict";

// One command starts at most this many sends. Larger lists remain queued and
// require another explicit "!schedule start" command for the next batch.
const MAX_BATCH = 20;
const MAX_QUEUE_ITEMS = 700;
const DEFAULT_BASE_MINUTES = 2;
const MIN_BASE_MINUTES = 0.001;
const MAX_BASE_MINUTES = 60;

const queues = new Map();
const activeSessions = new Map();

function assertAllowedThread(threadID) {
  const allowed = String(process.env.ALLOWED_GC_ID || "").trim();
  const actual = String(threadID || "").trim();

  if (!allowed) {
    throw new Error("ALLOWED_GC_ID is not configured.");
  }
  if (!actual || actual !== allowed) {
    throw new Error("Scheduler is restricted to ALLOWED_GC_ID.");
  }

  return actual;
}

function getQueue(threadID) {
  const id = assertAllowedThread(threadID);
  let state = queues.get(id);

  if (!state) {
    state = {
      items: [],
      sent: 0,
      failed: 0,
      lastError: null,
      updatedAt: null,
    };
    queues.set(id, state);
  }

  return state;
}

function enqueueItems(threadID, items) {
  const state = getQueue(threadID);

  if (activeSessions.has(String(threadID))) {
    throw new Error("A scheduler batch is already running.");
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Provide at least one message.");
  }
  if (state.items.length > 0) {
    throw new Error("There are already pending messages. Use !schedule start to continue them.");
  }
  if (items.length > MAX_QUEUE_ITEMS) {
    throw new Error("A schedule can contain at most " + MAX_QUEUE_ITEMS + " messages.");
  }

  const normalized = items.map((item, index) => {
    const value = typeof item === "string" ? item : item?.text;
    if (typeof value !== "string" || !value.trim()) {
      throw new Error("Message " + (index + 1) + " is empty or invalid.");
    }
    if (value.length > 2000) {
      throw new Error("Message " + (index + 1) + " exceeds 2,000 characters.");
    }
    return value.trim();
  });

  state.items.push(...normalized);
  state.lastError = null;
  state.updatedAt = new Date().toISOString();

  return {
    queued: state.items.length,
    added: normalized.length,
  };
}

function randomDelayMs(baseMinutes) {
  const baseMs = baseMinutes * 60_000;
  return baseMs * (0.5 + Math.random());
}

function sendMessageAsync(api, text, threadID) {
  return new Promise((resolve, reject) => {
    if (typeof api?.sendMessage !== "function") {
      reject(new Error("api.sendMessage is unavailable."));
      return;
    }

    let settled = false;
    const finish = (error, info) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(info);
    };

    try {
      const result = api.sendMessage(text, threadID, (error, info) => {
        finish(error, info);
      });

      if (result && typeof result.then === "function") {
        result.then(info => finish(null, info), finish);
      }
    } catch (error) {
      finish(error);
    }
  });
}

function interruptibleSleep(session, ms) {
  if (session.stopped) return Promise.resolve(false);

  return new Promise(resolve => {
    let settled = false;

    const finish = completed => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (session.cancelSleep === cancel) session.cancelSleep = null;
      resolve(completed);
    };

    const cancel = () => finish(false);
    const timer = setTimeout(() => finish(!session.stopped), ms);
    session.cancelSleep = cancel;
  });
}

async function startSession(api, threadID, options = {}) {
  const id = assertAllowedThread(threadID);

  if (activeSessions.has(id)) {
    throw new Error("A scheduler batch is already active in this group.");
  }

  const state = getQueue(id);
  if (!state.items.length) {
    throw new Error("There are no pending messages. Use !schedule start with message lines first.");
  }

  const baseMinutes = options.baseMinutes == null
    ? DEFAULT_BASE_MINUTES
    : Number(options.baseMinutes);

  if (
    !Number.isFinite(baseMinutes) ||
    baseMinutes < MIN_BASE_MINUTES ||
    baseMinutes > MAX_BASE_MINUTES
  ) {
    throw new Error(
      "baseMinutes must be between " + MIN_BASE_MINUTES + " and " + MAX_BASE_MINUTES + "."
    );
  }

  const onBeforeSend = options.onBeforeSend;
  if (onBeforeSend !== undefined && typeof onBeforeSend !== "function") {
    throw new TypeError("onBeforeSend must be a function.");
  }

  if (typeof api?.sendMessage !== "function") {
    throw new Error("api.sendMessage is unavailable.");
  }

  const session = {
    stopped: false,
    sentThisBatch: 0,
    startedAt: new Date().toISOString(),
    cancelSleep: null,
    stop() {
      if (this.stopped) return;
      this.stopped = true;
      if (this.cancelSleep) {
        this.cancelSleep();
        this.cancelSleep = null;
      }
    },
  };

  activeSessions.set(id, session);

  try {
    while (
      !session.stopped &&
      session.sentThisBatch < MAX_BATCH &&
      state.items.length > 0
    ) {
      const originalText = state.items[0];
      let text = originalText;

      try {
        if (onBeforeSend) {
          const transformed = await onBeforeSend(api, id, text);
          if (typeof transformed === "string") text = transformed;
        }

        if (session.stopped) break;
        if (typeof text !== "string" || !text.trim()) {
          throw new Error("The message hook returned empty or invalid text.");
        }

        await sendMessageAsync(api, text, id);

        // Remove only after a confirmed send. A failed item stays at the
        // queue head so an admin can retry it with a later start command.
        state.items.shift();
        state.sent += 1;
        session.sentThisBatch += 1;
        state.lastError = null;
        state.updatedAt = new Date().toISOString();
      } catch (error) {
        state.failed += 1;
        state.lastError = String(error?.message || error).slice(0, 500);
        state.updatedAt = new Date().toISOString();
        console.error("[SCHEDULER] Message send failed; batch paused:", state.lastError);
        break;
      }

      if (
        !session.stopped &&
        session.sentThisBatch < MAX_BATCH &&
        state.items.length > 0
      ) {
        const completed = await interruptibleSleep(
          session,
          randomDelayMs(baseMinutes)
        );
        if (!completed) break;
      }
    }

    return {
      sentThisBatch: session.sentThisBatch,
      totalSent: state.sent,
      pending: state.items.length,
      stopped: session.stopped,
      failed: state.failed,
    };
  } finally {
    session.stop();
    if (activeSessions.get(id) === session) {
      activeSessions.delete(id);
    }
  }
}

function stopSession(threadID) {
  const id = assertAllowedThread(threadID);
  const session = activeSessions.get(id);
  if (!session) return false;
  session.stop();
  return true;
}

function getSessionStatus(threadID) {
  const id = assertAllowedThread(threadID);
  const state = getQueue(id);
  const session = activeSessions.get(id);

  return {
    active: Boolean(session),
    stopped: Boolean(session?.stopped),
    sentThisBatch: session?.sentThisBatch || 0,
    sent: state.sent,
    failed: state.failed,
    pending: state.items.length,
    lastError: state.lastError,
    startedAt: session?.startedAt || null,
    updatedAt: state.updatedAt,
    maxBatch: MAX_BATCH,
  };
}

module.exports = {
  MAX_BATCH,
  MAX_QUEUE_ITEMS,
  DEFAULT_BASE_MINUTES,
  enqueueItems,
  startSession,
  stopSession,
  getSessionStatus,
};
