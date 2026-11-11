"use strict";

const DEFAULT_DELAY_MS = 2200;
const DEFAULT_MAX_WAIT_MS = 6500;
const DEFAULT_MAX_MESSAGES = 10;
const DEFAULT_MAX_CHARS = 4000;

function boundedNumber(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.floor(number))) : fallback;
}

function createMessageDebouncer(options = {}) {
  const delayMs = boundedNumber(options.delayMs ?? process.env.ECLIPSE_AI_DEBOUNCE_MS, DEFAULT_DELAY_MS, 250, 10000);
  const maxWaitMs = boundedNumber(options.maxWaitMs ?? process.env.ECLIPSE_AI_DEBOUNCE_MAX_WAIT_MS, DEFAULT_MAX_WAIT_MS, delayMs, 20000);
  const maxMessages = boundedNumber(options.maxMessages, DEFAULT_MAX_MESSAGES, 2, 30);
  const maxChars = boundedNumber(options.maxChars, DEFAULT_MAX_CHARS, 256, 12000);
  const buffers = new Map();

  function flush(key) {
    const buffer = buffers.get(key);
    if (!buffer) return false;
    buffers.delete(key);
    clearTimeout(buffer.timer);
    clearTimeout(buffer.maxTimer);

    const messages = buffer.messages;
    if (!messages.length) return false;
    const originalText = messages.map(item => item.originalText).filter(Boolean).join("\n").slice(0, maxChars);
    const text = messages.map(item => item.text).filter(Boolean).join("\n").slice(0, maxChars);
    const latest = messages[messages.length - 1];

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
      };
      buffers.set(normalizedKey, buffer);
      buffer.maxTimer = setTimeout(() => flush(normalizedKey), maxWaitMs);
      buffer.maxTimer.unref?.();
    }

    const messageID = String(item.messageID || item.event?.messageID || "").trim();
    if (messageID && buffer.messages.some(existing => existing.messageID === messageID)) {
      clearTimeout(buffer.timer);
      buffer.timer = setTimeout(() => flush(normalizedKey), delayMs);
      buffer.timer.unref?.();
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

    const totalChars = buffer.messages.reduce((sum, message) => sum + message.originalText.length, 0);
    while (buffer.messages.length > 1 && totalChars > maxChars) {
      const removed = buffer.messages.shift();
      // Recompute below; bounded to at most maxMessages entries.
      if (!removed) break;
      const remainingChars = buffer.messages.reduce((sum, message) => sum + message.originalText.length, 0);
      if (remainingChars <= maxChars) break;
    }

    clearTimeout(buffer.timer);
    buffer.timer = setTimeout(() => flush(normalizedKey), delayMs);
    buffer.timer.unref?.();
    return true;
  }

  function clear(key) {
    const buffer = buffers.get(String(key || "").trim());
    if (!buffer) return false;
    clearTimeout(buffer.timer);
    clearTimeout(buffer.maxTimer);
    buffers.delete(String(key || "").trim());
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
