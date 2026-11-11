"use strict";

const DEFAULT_DELAY_MS = 2200;
const DEFAULT_MAX_WAIT_MS = 6500;
const DEFAULT_MAX_MESSAGES = 10;
const DEFAULT_MAX_CHARS = 4000;

function boundedNumber(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number)
    ? Math.max(min, Math.min(max, Math.floor(number)))
    : fallback;
}

function createMessageDebouncer(options = {}) {
  const delayMs = boundedNumber(
    options.delayMs ?? process.env.ECLIPSE_AI_DEBOUNCE_MS,
    DEFAULT_DELAY_MS,
    250,
    10000
  );
  const maxWaitMs = boundedNumber(
    options.maxWaitMs ?? process.env.ECLIPSE_AI_DEBOUNCE_MAX_WAIT_MS,
    DEFAULT_MAX_WAIT_MS,
    delayMs,
    20000
  );
  const maxMessages = boundedNumber(options.maxMessages, DEFAULT_MAX_MESSAGES, 2, 30);
  const maxChars = boundedNumber(options.maxChars, DEFAULT_MAX_CHARS, 256, 12000);
  const buffers = new Map();
  const inFlight = new Set();

  function flush(key) {
    const buffer = buffers.get(key);
    if (!buffer) return false;

    clearTimeout(buffer.timer);
    clearTimeout(buffer.maxTimer);

    // Preserve turn order when a new burst settles while this conversation's
    // previous AI request is still running.
    if (inFlight.has(key)) {
      buffer.ready = true;
      return false;
    }

    buffers.delete(key);
    const messages = buffer.messages;
    if (!messages.length) return false;

    const originalText = messages
      .map(item => item.originalText)
      .filter(Boolean)
      .join("\n")
      .slice(0, maxChars);
    const text = messages
      .map(item => item.text)
      .filter(Boolean)
      .join("\n")
      .slice(0, maxChars);
    const latest = messages[messages.length - 1];

    inFlight.add(key);
    Promise.resolve()
      .then(() => buffer.onFlush({
        key,
        event: latest.event,
        text,
        originalText,
        messageIDs: messages.map(item => item.messageID).filter(Boolean),
        messageCount: messages.length,
      }))
      .catch(error => {
        if (typeof options.onError === "function") options.onError(error, key);
        else console.error("[AI DEBOUNCE] Flush failed:", error?.message || error);
      })
      .finally(() => {
        inFlight.delete(key);
        const pending = buffers.get(key);
        if (pending?.ready) flush(key);
      });

    return true;
  }

  function enqueue(key, item, onFlush) {
    const normalizedKey = String(key || "").trim();
    if (!normalizedKey || !item || typeof onFlush !== "function") return false;

    let buffer = buffers.get(normalizedKey);
    if (!buffer) {
      buffer = {
        messages: [],
        timer: null,
        maxTimer: null,
        onFlush,
        ready: false,
      };
      buffers.set(normalizedKey, buffer);
      buffer.maxTimer = setTimeout(() => flush(normalizedKey), maxWaitMs);
    } else {
      // Use the most recently active API/handler after a reconnect.
      buffer.onFlush = onFlush;
    }

    const messageID = String(item.messageID || item.event?.messageID || "").trim();
    if (messageID && buffer.messages.some(existing => existing.messageID === messageID)) {
      buffer.ready = false;
      clearTimeout(buffer.timer);
      buffer.timer = setTimeout(() => flush(normalizedKey), delayMs);
      return true;
    }

    const originalText = String(item.originalText ?? item.text ?? "").trim();
    const text = String(item.text ?? originalText).trim();
    if (!originalText && !text) return true;

    buffer.messages.push({
      event: item.event || {},
      messageID,
      originalText,
      text,
    });

    while (buffer.messages.length > maxMessages) buffer.messages.shift();

    let totalChars = buffer.messages.reduce(
      (sum, message) => sum + message.originalText.length,
      0
    );
    while (buffer.messages.length > 1 && totalChars > maxChars) {
      const removed = buffer.messages.shift();
      if (!removed) break;
      totalChars -= removed.originalText.length;
    }

    buffer.ready = false;
    clearTimeout(buffer.timer);
    buffer.timer = setTimeout(() => flush(normalizedKey), delayMs);
    return true;
  }

  function clear(key) {
    const normalizedKey = String(key || "").trim();
    const buffer = buffers.get(normalizedKey);
    if (!buffer) return false;
    clearTimeout(buffer.timer);
    clearTimeout(buffer.maxTimer);
    buffers.delete(normalizedKey);
    return true;
  }

  function flushAll() {
    for (const key of [...buffers.keys()]) flush(key);
  }

  return {
    enqueue,
    flush,
    flushAll,
    clear,
    get size() { return buffers.size; },
    get delayMs() { return delayMs; },
    get maxWaitMs() { return maxWaitMs; },
  };
}

module.exports = {
  DEFAULT_DELAY_MS,
  DEFAULT_MAX_WAIT_MS,
  createMessageDebouncer,
};
