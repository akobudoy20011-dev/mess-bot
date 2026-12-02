"use strict";

const TRANSIENT_POSTGRES_CODES = new Set([
  "08000", "08001", "08003", "08006", "08007", "08P01",
  "53300", "57P01", "57P02", "57P03"
]);
const TRANSIENT_NODE_CODES = new Set([
  "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH",
  "ENETUNREACH", "EAI_AGAIN", "EPIPE"
]);

function isTransientDatabaseStartupError(error) {
  const code = String(error?.code || "").toUpperCase();
  if (TRANSIENT_POSTGRES_CODES.has(code) || TRANSIENT_NODE_CODES.has(code)) return true;

  const message = String(error?.message || error || "");
  return /connection timeout|timeout exceeded when trying to connect|temporary failure in name resolution|connection terminated unexpectedly|server closed the connection unexpectedly|the database system is starting up/i.test(message);
}

async function connectWithRetry(connect, options = {}) {
  if (typeof connect !== "function") throw new TypeError("connect must be a function.");

  const maxAttempts = Math.max(1, Math.min(5, Math.floor(Number(options.maxAttempts) || 3)));
  const delays = Array.isArray(options.delays) ? options.delays : [1_000, 3_000];
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const log = typeof options.log === "function" ? options.log : () => {};

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await connect();
    } catch (error) {
      if (attempt >= maxAttempts || !isTransientDatabaseStartupError(error)) throw error;
      const delayMs = Math.max(0, Number(delays[attempt - 1] ?? delays[delays.length - 1]) || 0);
      log({ attempt, nextAttempt: attempt + 1, maxAttempts, delayMs, code: error?.code || null });
      await sleep(delayMs);
    }
  }
}

module.exports = { connectWithRetry, isTransientDatabaseStartupError };
