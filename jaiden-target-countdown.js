"use strict";

const ENDING_PHRASE = "COUNTDOWN COMPLETE — YOU WENT QUIET FOR 5 MINUTES.";

function createJaidenTargetCountdown(options = {}) {
  const inactivityMs = Math.max(1, Number(options.inactivityMs) || 300_000);
  const countIntervalMs = Math.max(1, Number(options.countIntervalMs) || 2_000);
  const sendMessage = options.sendMessage;
  const states = new Map();

  function clearTimer(state) {
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
  }

  function stop(threadID) {
    const key = String(threadID || "").trim();
    const state = states.get(key);
    if (!state) return false;
    clearTimer(state);
    state.counting = false;
    state.runId += 1;
    states.delete(key);
    return true;
  }

  function scheduleInactivity(key, state) {
    clearTimer(state);
    state.timer = setTimeout(() => {
      state.timer = null;
      if (states.get(key) !== state || state.counting) return;
      state.counting = true;
      const runId = ++state.runId;
      try {
        options.onCountdownStart?.(key);
      } catch (error) {
        options.onError?.(key, error);
      }
      void sendNumber(key, state, 1, runId);
    }, inactivityMs);
  }

  async function deliver(key, state, message, runId) {
    if (states.get(key) !== state || !state.counting || state.runId !== runId) return false;
    try {
      if (typeof sendMessage !== "function") throw new Error("Countdown sendMessage callback is not configured.");
      await sendMessage(state.api, message, key);
      return states.get(key) === state && state.counting && state.runId === runId;
    } catch (error) {
      if (states.get(key) === state && state.runId === runId) {
        clearTimer(state);
        state.counting = false;
        state.runId += 1;
        options.onError?.(key, error);
      }
      return false;
    }
  }

  async function sendNumber(key, state, number, runId) {
    const stillCurrent = await deliver(key, state, String(number), runId);
    if (!stillCurrent) return;

    if (number >= 100) {
      const phraseSent = await deliver(key, state, ENDING_PHRASE, runId);
      if (!phraseSent) return;
      clearTimer(state);
      state.counting = false;
      state.runId += 1;
      state.api = null;
      try {
        options.onCountdownFinish?.(key);
      } catch (error) {
        options.onError?.(key, error);
      }
      return;
    }

    state.timer = setTimeout(() => {
      state.timer = null;
      void sendNumber(key, state, number + 1, runId);
    }, countIntervalMs);
  }

  function noteTargetActivity({ threadID, targetID, api } = {}) {
    const key = String(threadID || "").trim();
    const targetKey = String(targetID || "").trim();
    if (!key || !targetKey || !api) return false;

    let state = states.get(key);
    if (state && state.targetID !== targetKey) {
      stop(key);
      state = null;
    }
    if (!state) {
      state = {
        targetID: targetKey,
        api,
        timer: null,
        counting: false,
        runId: 0,
      };
      states.set(key, state);
    }

    if (state.counting) {
      clearTimer(state);
      state.counting = false;
      state.runId += 1;
      try {
        options.onCountdownCancel?.(key);
      } catch (error) {
        options.onError?.(key, error);
      }
    }
    state.api = api;
    scheduleInactivity(key, state);
    return true;
  }

  function handleIncomingMessage({ threadID, senderID, api } = {}) {
    const key = String(threadID || "").trim();
    const senderKey = String(senderID || "").trim();
    const state = states.get(key);
    if (!state || !state.counting) return { suppress: false, cancelled: false };

    if (senderKey !== state.targetID) {
      return { suppress: true, cancelled: false };
    }

    // The selected target has returned. Cancel now, before normal routing.
    noteTargetActivity({ threadID: key, targetID: state.targetID, api: api || state.api });
    return { suppress: false, cancelled: true };
  }

  function isCounting(threadID) {
    return Boolean(states.get(String(threadID || "").trim())?.counting);
  }

  return { noteTargetActivity, handleIncomingMessage, isCounting, stop };
}

module.exports = { createJaidenTargetCountdown, ENDING_PHRASE };
