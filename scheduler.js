"use strict";

// One start processes at most this many messages; remaining messages stay queued.
const MAX_BATCH = 20;
const MAX_QUEUE_ITEMS = 700;
const DEFAULT_BASE_MINUTES = 2;
const MIN_BASE_MINUTES = 0.001;
const MAX_BASE_MINUTES = 60;

const queues = new Map();
const activeSessions = new Map();

function normalizeThreadID(threadID) {
  const id = String(threadID || "").trim();
  if (!id || id.length > 128) throw new Error("A valid threadID is required.");
  return id;
}

function getQueue(threadID) {
  const id = normalizeThreadID(threadID);
  let state = queues.get(id);
  if (!state) {
    state = { items: [], sent: 0, failed: 0, lastError: null, updatedAt: null };
    queues.set(id, state);
  }
  return state;
}

function enqueueItems(threadID, items) {
  const id = normalizeThreadID(threadID);
  const state = getQueue(id);

  if (activeSessions.has(id)) throw new Error("A scheduler batch is already running in this group.");
  if (!Array.isArray(items) || items.length === 0) throw new Error("Provide at least one message.");
  if (items.length > MAX_QUEUE_ITEMS) throw new Error("A schedule can contain at most " + MAX_QUEUE_ITEMS + " messages.");
  if (state.items.length) throw new Error("This group already has pending messages. Resume the existing queue first.");

  const normalized = items.map((item, index) => {
    const value = typeof item === "string" ? item : item?.text;
    if (typeof value !== "string" || !value.trim()) throw new Error("Message " + (index + 1) + " is empty or invalid.");
    if (value.length > 2000) throw new Error("Message " + (index + 1) + " exceeds 2,000 characters.");
    return value.trim();
  });

  state.items.push(...normalized);
  state.lastError = null;
  state.updatedAt = new Date().toISOString();
  return { threadID: id, added: normalized.length, queued: state.items.length, pending: state.items.length };
}

function randomDelayMs(baseMinutes) {
  return baseMinutes * 60_000 * (0.5 + Math.random());
}

function sendMessageAsync(api, message, threadID, sendOverride) {
  return new Promise((resolve, reject) => {
    const send = typeof sendOverride === "function"
      ? sendOverride
      : (messenger, text, targetThreadID, callback) => messenger.sendMessage(text, targetThreadID, callback);
    if (typeof send !== "function" || (typeof sendOverride !== "function" && typeof api?.sendMessage !== "function")) {
      return reject(new Error("Messenger send function is unavailable."));
    }
    let settled = false;
    const finish = (error, info) => {
      if (settled) return;
      settled = true;
      error ? reject(error) : resolve(info);
    };
    try {
      const result = send(api, message, threadID, (error, info) => finish(error, info));
      if (result && typeof result.then === "function") result.then(info => finish(null, info), error => finish(error));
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
  const id = normalizeThreadID(threadID);
  if (activeSessions.has(id)) throw new Error("A scheduler batch is already active in this group.");

  const state = getQueue(id);
  if (!state.items.length) throw new Error("There are no pending messages for this group.");

  const baseMinutes = options.baseMinutes == null ? DEFAULT_BASE_MINUTES : Number(options.baseMinutes);
  if (!Number.isFinite(baseMinutes) || baseMinutes < MIN_BASE_MINUTES || baseMinutes > MAX_BASE_MINUTES) {
    throw new Error("baseMinutes must be between " + MIN_BASE_MINUTES + " and " + MAX_BASE_MINUTES + ".");
  }
  const onBeforeSend = options.onBeforeSend;
  const sendOverride = options.sendMessage;
  if (onBeforeSend !== undefined && typeof onBeforeSend !== "function") throw new TypeError("onBeforeSend must be a function.");
  if (sendOverride !== undefined && typeof sendOverride !== "function") throw new TypeError("sendMessage must be a function.");
  if (typeof sendOverride !== "function" && typeof api?.sendMessage !== "function") throw new Error("api.sendMessage is unavailable.");

  const session = {
    threadID: id,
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

  // Acquire the lock synchronously before the first await.
  activeSessions.set(id, session);

  try {
    while (!session.stopped && session.sentThisBatch < MAX_BATCH && state.items.length) {
      const originalText = state.items[0];
      let text = originalText;

      try {
        if (onBeforeSend) {
          const transformed = await onBeforeSend(api, id, text);
          if (typeof transformed === "string") text = transformed;
        }
        if (session.stopped) break;
        if (typeof text !== "string" || !text.trim()) throw new Error("Message hook returned empty or invalid text.");

        await sendMessageAsync(api, text, id, sendOverride);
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

      if (!session.stopped && session.sentThisBatch < MAX_BATCH && state.items.length) {
        const completed = await interruptibleSleep(session, randomDelayMs(baseMinutes));
        if (!completed) break;
      }
    }

    return getSessionStatus(id);
  } finally {
    session.stop();
    if (activeSessions.get(id) === session) activeSessions.delete(id);
  }
}

function stopSession(threadID) {
  const id = normalizeThreadID(threadID);
  const session = activeSessions.get(id);
  if (!session) return false;
  session.stop();
  return true;
}

function getSessionStatus(threadID) {
  const id = normalizeThreadID(threadID);
  const state = getQueue(id);
  const session = activeSessions.get(id);
  return {
    threadID: id,
    active: Boolean(session),
    stopped: Boolean(session?.stopped),
    sentThisBatch: session?.sentThisBatch || 0,
    sent: state.sent,
    remaining: state.items.length,
    pending: state.items.length,
    failed: state.failed,
    lastError: state.lastError,
    startedAt: session?.startedAt || null,
    updatedAt: state.updatedAt,
    maxBatch: MAX_BATCH,
  };
}

function getActiveThreadIDs() {
  return Array.from(activeSessions.keys());
}

module.exports = {
  MAX_BATCH,
  MAX_QUEUE_ITEMS,
  DEFAULT_BASE_MINUTES,
  enqueueItems,
  startSession,
  stopSession,
  getSessionStatus,
  getActiveThreadIDs,
};
