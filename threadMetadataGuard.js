"use strict";

const CACHE_TTL_MS = 30_000;
const RATE_LIMIT_COOLDOWN_MS = 60_000;
const IN_FLIGHT = new Map();
const CACHE = new Map();
const RATE_LIMIT_COOLDOWNS = new Map();

function normalizeThreadId(value) {
  return String(value ?? "").trim();
}

function getCooldownKey(api, threadId) {
  const account = api && typeof api === "object" && api.__accountId ? String(api.__accountId) : "default";
  return `${account}:${normalizeThreadId(threadId)}`;
}

function getCachedThreadInfo(api, threadId) {
  const key = getCooldownKey(api, threadId);
  const entry = CACHE.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    CACHE.delete(key);
    return null;
  }
  return entry.value;
}

function storeCachedThreadInfo(api, threadId, value) {
  if (!value || typeof value !== "object") return;
  const key = getCooldownKey(api, threadId);
  CACHE.set(key, { value, at: Date.now() });
}

function isRateLimitError(error) {
  const text = String(
    error?.message ||
    error?.errorDescription ||
    error?.errorSummary ||
    error?.error ||
    error ||
    ""
  ).toLowerCase();

  return (
    text.includes("rate limit") ||
    text.includes("too many requests") ||
    text.includes("temporarily blocked") ||
    text.includes("throttled") ||
    text.includes("1675004")
  );
}

function isCooldownActive(api, threadId) {
  const key = getCooldownKey(api, threadId);
  const until = RATE_LIMIT_COOLDOWNS.get(key);
  if (!until) return false;
  if (Date.now() >= until) {
    RATE_LIMIT_COOLDOWNS.delete(key);
    return false;
  }
  return true;
}

function markRateLimited(api, threadId) {
  const key = getCooldownKey(api, threadId);
  RATE_LIMIT_COOLDOWNS.set(key, Date.now() + RATE_LIMIT_COOLDOWN_MS);
}

async function getThreadMetadataCached(api, threadId, options = {}) {
  const id = normalizeThreadId(threadId);
  if (!id || !api || typeof api !== "object") {
    return null;
  }

  if (isCooldownActive(api, id)) {
    return null;
  }

  const cached = getCachedThreadInfo(api, id);
  if (cached) {
    return cached;
  }

  const flightKey = getCooldownKey(api, id);
  const inFlight = IN_FLIGHT.get(flightKey);
  if (inFlight) {
    return inFlight;
  }

  const request = (async () => {
    try {
      const timeoutMs = Number(options.timeoutMs || 8000);
      const info = await new Promise((resolve, reject) => {
        let settled = false;
        let timer = null;

        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (error) reject(error);
          else resolve(value ?? null);
        };

        timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          resolve(null);
        }, timeoutMs);

        try {
          if (typeof api.getThreadInfo === "function") {
            const result = api.getThreadInfo(id, (error, data) => finish(error, data));
            if (result && typeof result.then === "function") {
              result.then(
                (value) => {
                  if (value != null) finish(null, value);
                },
                (error) => finish(error)
              );
            }
            return;
          }

          if (typeof api.getThreadList === "function") {
            const listResult = api.getThreadList(1000, null, [], (error, rows) => {
              if (error) return finish(error);
              const match = Array.isArray(rows)
                ? rows.find((item) => String(item?.threadID ?? item?.threadId ?? item?.thread_id ?? "").trim() === id)
                : null;
              finish(null, match || null);
            });

            if (listResult && typeof listResult.then === "function") {
              listResult.then(
                (rows) => {
                  const match = Array.isArray(rows)
                    ? rows.find((item) => String(item?.threadID ?? item?.threadId ?? item?.thread_id ?? "").trim() === id)
                    : null;
                  finish(null, match || null);
                },
                (error) => finish(error)
              );
            }
            return;
          }

          finish(null, null);
        } catch (error) {
          finish(error);
        }
      });

      if (info && typeof info === "object") {
        storeCachedThreadInfo(api, id, info);
      }
      return info || null;
    } catch (error) {
      if (isRateLimitError(error)) {
        markRateLimited(api, id);
      }
      return null;
    } finally {
      IN_FLIGHT.delete(flightKey);
    }
  })();

  IN_FLIGHT.set(flightKey, request);
  return request;
}

module.exports = {
  getThreadMetadataCached,
  isRateLimitError,
  isCooldownActive,
  markRateLimited,
};

