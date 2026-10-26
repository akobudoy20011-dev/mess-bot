"use strict";

const { typeBeforeSend } = require("./typingIndicator");

const SEND_TIMEOUT_MS = Math.max(
  5_000,
  Math.min(120_000, Number(process.env.ECLIPSE_GAME_SEND_TIMEOUT_MS || 35_000))
);

function sendGameMessage(api, threadID, text) {
  const configuredMin = Number(process.env.ECLIPSE_GAME_HUMAN_DELAY_MIN_MS || 350);
  const configuredMax = Number(process.env.ECLIPSE_GAME_HUMAN_DELAY_MAX_MS || 1500);
  const minDelay = Number.isFinite(configuredMin) ? Math.max(0, Math.min(5000, configuredMin)) : 350;
  const maxDelay = Number.isFinite(configuredMax) ? Math.max(minDelay, Math.min(7000, configuredMax)) : 1500;
  const messageLength = String(text || "").length;
  const delay = Math.min(maxDelay, minDelay + Math.floor(messageLength / 35) * 75);

  return typeBeforeSend(api, threadID, text, { ms: delay, sendTimeoutMs: SEND_TIMEOUT_MS }, () =>
    new Promise((resolve, reject) => {
      let finished = false;
      const finish = (error, messageInfo) => {
        if (finished) return;
        finished = true;
        if (error) reject(error);
        else resolve(messageInfo || null);
      };
      try {
        api.sendMessage(text, threadID, (error, messageInfo) => finish(error, messageInfo));
      } catch (error) {
        finish(error);
      }
    })
  );
}

module.exports = { sendGameMessage, SEND_TIMEOUT_MS };
