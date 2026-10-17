"use strict";

// Bot B has its own message router. It never imports or calls Bot A's
// handleMessage, moderation helpers, global API, or thread-keyed state.
function createAccountMessageProcessor({ manager, pool, logger = console }) {
  const windows = new Map();
  const recentMessageIds = new Map();
  const sendWindows = new Map();
  const lastSendAt = new Map();
  const MAX_LINES = 500;
  const WINDOW_MS = 8000;
  const MAX_MESSAGES = 9;

  async function getConfig(accountId) {
    const result = await pool.query(
      "SELECT config FROM messenger_account_config WHERE account_id = $1",
      [String(accountId)]
    );
    return result.rows?.[0]?.config || {};
  }

  async function setConfig(accountId, patch) {
    const current = await getConfig(accountId);
    const next = { ...current, ...patch };
    await pool.query(
      "INSERT INTO messenger_account_config (account_id, config, updated_at) VALUES ($1, $2::jsonb, NOW()) ON CONFLICT (account_id) DO UPDATE SET config = EXCLUDED.config, updated_at = NOW()",
      [String(accountId), JSON.stringify(next)]
    );
    return next;
  }

  async function markHandled(accountId) {
    await pool.query(
      "INSERT INTO eclipse_account_analytics (account_id, events_received, messages_handled, handler_errors, last_event_at) VALUES ($1, 0, 1, 0, NOW()) ON CONFLICT (account_id) DO UPDATE SET messages_handled = eclipse_account_analytics.messages_handled + 1, updated_at = NOW()",
      [String(accountId)]
    );
    return true;
  }

  async function send(api, text, threadID, accountId, config = {}) {
    if (!api || typeof api.sendMessage !== "function") throw new Error("Account sendMessage is unavailable.");
    const id = String(accountId);
    const now = Date.now();
    const previous = lastSendAt.get(id) || 0;
    if (now - previous < 1000) return false;
    const cap = Number.isInteger(Number(config.trafficLimitPerMinute)) ? Math.max(1, Math.min(120, Number(config.trafficLimitPerMinute))) : 30;
    const prior = (sendWindows.get(id) || []).filter(at => now - at < 60000);
    if (prior.length >= cap) return false;
    prior.push(now);
    sendWindows.set(id, prior);
    lastSendAt.set(id, now);
    if (typeof manager?.sendMessage !== "function") throw new Error("The account-scoped send governor is unavailable.");
    try {
      await manager.sendMessage(accountId, api, text, threadID);
    } catch (error) {
      if (error?.code === "ACCOUNT_SEND_RATE_LIMITED") return false;
      throw error;
    }
    return true;
  }

  async function handle({ accountId, account, api, event }) {
    if (!event) return false;
    try {
      await pool.query(
        "INSERT INTO eclipse_account_analytics (account_id, events_received, messages_handled, handler_errors, last_event_at) VALUES ($1, 1, 0, 0, NOW()) ON CONFLICT (account_id) DO UPDATE SET events_received = eclipse_account_analytics.events_received + 1, last_event_at = NOW(), updated_at = NOW()",
        [String(accountId)]
      );
    } catch (error) { logger.warn?.("[BOT-B] Could not persist event telemetry:", error?.message || error); }
    const threadID = String(event?.threadID || event?.threadId || "");
    const senderID = String(event?.senderID || event?.senderId || "");
    const body = String(event?.body || "").trim().slice(0, 5000);
    if (!threadID) return false;

    // Enforce local bans when a banned account rejoins a group. Event payload
    // variants are normalized defensively; unknown shapes are ignored.
    if (event.type === "event" && String(event.logMessageType || "") === "log:subscribe") {
      const data = event.logMessageData || {};
      const additions = Array.isArray(data.addedParticipants) ? data.addedParticipants
        : Array.isArray(data.added_participants) ? data.added_participants : [];
      let removedAny = false;
      for (const participant of additions) {
        const userID = String(typeof participant === "object"
          ? (participant?.userFbId || participant?.userID || participant?.userId || participant?.id || "")
          : participant);
        if (!/^\d{6,20}$/.test(userID)) continue;
        const banned = await pool.query(
          "SELECT 1 FROM eclipse_account_bans WHERE account_id = $1 AND thread_id = $2 AND user_id = $3 LIMIT 1",
          [String(accountId), threadID, userID]
        );
        if (!banned.rows?.length || typeof manager?.removeMember !== "function") continue;
        try {
          await manager.removeMember(accountId, api, userID, threadID);
          removedAny = true;
          logger.warn?.("[BOT-B MODERATION] Removed locally banned rejoiner " + userID + " from account " + accountId + " group " + threadID);
        } catch (error) {
          logger.warn?.("[BOT-B MODERATION] Banned rejoin removal failed for account " + accountId + ": " + String(error?.message || error).slice(0, 120));
        }
      }
      return removedAny ? markHandled(accountId) : false;
    }
    if (!senderID || !["message", "message_reply"].includes(event.type)) return false;

    const messageID = String(event.messageID || event.messageId || "");
    const dedupeKey = String(accountId) + ":" + messageID;
    if (messageID && recentMessageIds.has(dedupeKey)) return false;
    if (messageID) {
      recentMessageIds.set(dedupeKey, Date.now());
      if (recentMessageIds.size > 5000) {
        const cutoff = Date.now() - 120000;
        for (const [key, at] of recentMessageIds) if (at < cutoff) recentMessageIds.delete(key);
      }
    }

    const config = await getConfig(accountId);
    const groupState = await pool.query(
      "SELECT settings FROM eclipse_account_group_state WHERE account_id = $1 AND thread_id = $2",
      [String(accountId), threadID]
    );
    const groupSettings = groupState.rows?.[0]?.settings || {};
    const ownID = String(api?.getCurrentUserID?.() || "");
    if (senderID === ownID) return false;
    const banned = await pool.query(
      "SELECT 1 FROM eclipse_account_bans WHERE account_id = $1 AND thread_id = $2 AND user_id = $3 LIMIT 1",
      [String(accountId), threadID, senderID]
    );
    if (banned.rows?.length) return false;

    const adminIds = Array.isArray(config.adminUserIds)
      ? config.adminUserIds.map(String).filter(id => /^\d{6,20}$/.test(id))
      : [];
    const isAdmin = adminIds.includes(senderID);
    const command = body.match(/^\/eclipse\s+(automation|admins|status)(?:\s+([\s\S]+))?$/i);

    if (command && isAdmin) {
      const action = command[1].toLowerCase();
      const argument = String(command[2] || "").trim();
      if (action === "status") {
        await send(api, "Bot B is connected. Automatic replies: " + (config.automationEnabled === true ? "ON" : "OFF") + ". Anti-spam: " + (config.antiSpamEnabled === true ? "ON" : "OFF") + ".", threadID, accountId, config);
      } else if (action === "automation" && /^(on|off)$/i.test(argument)) {
        const enabled = argument.toLowerCase() === "on";
        await setConfig(accountId, { automationEnabled: enabled });
        await send(api, "Bot B automatic replies " + (enabled ? "enabled" : "disabled") + " for this account.", threadID, accountId, config);
      } else if (action === "admins" && /^list$/i.test(argument)) {
        await send(api, "Bot B admin IDs: " + (adminIds.join(", ") || "(none configured)") + ".", threadID, accountId, config);
      } else {
        await send(api, "Commands: /eclipse status, /eclipse automation on|off, /eclipse admins list", threadID, accountId, config);
      }
      return markHandled(accountId);
    }

    if (config.antiSpamEnabled === true && body) {
      const key = String(accountId) + ":" + threadID + ":" + senderID;
      const now = Date.now();
      const previous = windows.get(key) || [];
      const current = previous.filter(at => now - at < WINDOW_MS);
      current.push(now);
      windows.set(key, current);
      if (windows.size > 10000) {
        for (const [candidate, times] of windows) if (!times.length || now - times[times.length - 1] > WINDOW_MS * 3) windows.delete(candidate);
      }
      if (current.length > MAX_MESSAGES && !isAdmin) {
        logger.warn?.("[BOT-B ANTI-SPAM] Account " + accountId + " exceeded per-sender threshold in " + threadID);
        const warning = await pool.query(
          "SELECT warned_at, count FROM eclipse_account_spam_warnings WHERE account_id = $1 AND thread_id = $2 AND user_id = $3",
          [String(accountId), threadID, senderID]
        );
        const lastWarning = warning.rows?.[0]?.warned_at ? new Date(warning.rows[0].warned_at).getTime() : 0;
        const priorWarnings = Number(warning.rows?.[0]?.count || 0);
        if (!lastWarning || now - lastWarning >= 120000) {
          await pool.query(
            "INSERT INTO eclipse_account_spam_warnings (account_id, thread_id, user_id, warned_at, count) VALUES ($1, $2, $3, NOW(), 1) ON CONFLICT (account_id, thread_id, user_id) DO UPDATE SET warned_at = NOW(), count = eclipse_account_spam_warnings.count + 1",
            [String(accountId), threadID, senderID]
          );
          if (priorWarnings >= 1 && config.moderationEnabled === true && typeof manager?.removeMember === "function" && typeof api.getThreadInfo === "function") {
            let removed = false;
            try {
              const info = await new Promise((resolve, reject) => api.getThreadInfo(threadID, (error, value) => error ? reject(error) : resolve(value)));
              const participantIDs = Array.isArray(info?.participantIDs) ? info.participantIDs.map(String) : [];
              const adminIDs = Array.isArray(info?.adminIDs)
                ? info.adminIDs.map(item => String(typeof item === "object" ? (item?.id || item?.userID || item?.userId || "") : item))
                : null;
              if (participantIDs.includes(senderID) && Array.isArray(adminIDs) && adminIDs.length > 0 && !adminIDs.includes(senderID) && !adminIds.includes(senderID)) {
                await manager.removeMember(accountId, api, senderID, threadID);
                removed = true;
                logger.warn?.("[BOT-B ANTI-SPAM] Removed repeat spammer " + senderID + " from account " + accountId + " group " + threadID);
              }
            } catch (error) {
              logger.warn?.("[BOT-B ANTI-SPAM] Repeat-spam removal failed for account " + accountId + ": " + String(error?.message || error).slice(0, 120));
            }
            if (!removed) {
              try {
                await send(api, "Please slow down. Bot B's account-specific anti-spam protection detected repeated rapid messages.", threadID, accountId, config);
              } catch (error) {
                logger.warn?.("[BOT-B ANTI-SPAM] Warning send failed for account " + accountId + ": " + String(error?.message || error).slice(0, 120));
              }
            }
          } else {
            try {
              await send(api, "Please slow down. Bot B's account-specific anti-spam protection detected rapid messages.", threadID, accountId, config);
            } catch (error) {
              logger.warn?.("[BOT-B ANTI-SPAM] Warning send failed for account " + accountId + ": " + String(error?.message || error).slice(0, 120));
            }
          }
        }
        return markHandled(accountId);
      }
    }

    if (config.automationEnabled !== true || groupSettings.automationEnabled === false || !body || isAdmin) return false;
    const lines = Array.isArray(config.banatLines)
      ? config.banatLines.map(line => String(line || "").trim()).filter(Boolean).slice(0, MAX_LINES)
      : [];
    if (!lines.length) return false;
    const line = lines[Math.floor(Math.random() * lines.length)].slice(0, 1500);
    const sent = await send(api, line, threadID, accountId, config);
    if (!sent) return false;
    return markHandled(accountId);
  }

  return { handle, getConfig, setConfig };
}

module.exports = { createAccountMessageProcessor };
