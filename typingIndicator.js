"use strict";

/**
 * Messenger typing-indicator lifecycle for ws3-fca.
 * The API uses sendTypingIndicator(threadID, isTyping, callback):
 * true starts the bubble and false clears it.
 */

const ENABLED = !/^(false|0|no|off)$/i.test(
  String(process.env.TYPING_ENABLED || "true")
);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function reportTypingError(action, error) {
  if (error) {
    console.warn("[HUMAN-TYPING] " + action + " failed:", error?.message || error);
  }
}

function callTyping(api, threadID, active) {
  if (!api || !threadID || !ENABLED) return false;
  const key = String(threadID);

  try {
    if (typeof api.sendTypingIndicator === "function") {
      api.sendTypingIndicator(key, active, (error) => {
        reportTypingError(active ? "Start" : "Stop", error);
      });
      return true;
    }

    if (typeof api.sendTyping === "function") {
      api.sendTyping(key, active);
      return true;
    }

    console.warn("[HUMAN-TYPING] No supported typing-indicator API is available.");
  } catch (error) {
    reportTypingError(active ? "Start" : "Stop", error);
  }
  return false;
}

function startTyping(api, threadID) {
  return callTyping(api, threadID, true);
}

function stopTyping(api, threadID) {
  return callTyping(api, threadID, false);
}

/**
 * opts.ms is the prepared reply's typingMs. opts.skip bypasses typing and delay.
 * TYPING_ENABLED=false disables the visible indicator.
 */
async function typeBeforeSend(api, threadID, message, opts = {}, send) {
  if (typeof send !== "function") return false;
  if (opts.skip) return send();

  const duration = Math.max(0, Number(opts.ms) || 0);
  if (!duration) return send();

  if (ENABLED) startTyping(api, threadID);
  try {
    let remaining = duration;
    while (remaining > 0) {
      const slice = Math.min(4000, remaining);
      await sleep(slice);
      remaining -= slice;
      if (ENABLED && remaining > 0) {
        stopTyping(api, threadID);
        startTyping(api, threadID);
      }
    }
    return await send();
  } finally {
    if (ENABLED) stopTyping(api, threadID);
  }
}

module.exports = { typeBeforeSend, startTyping, stopTyping };
