"use strict";

/**
 * Normalize ws3-fca@2.0.1 to the Promise/callback surface used by ECLIPSE.
 * The legacy package uses callback-based group/reaction APIs and a different
 * sendMessage argument order.
 */
const LEGACY_CALL_TIMEOUT_MS = 15000;

function invokeLegacy(api, method, args, timeoutMs = LEGACY_CALL_TIMEOUT_MS) {
  if (typeof api?.[method] !== "function") {
    return Promise.reject(new Error("ws3-fca@2.0.1 API method unavailable: " + method));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => finish(new Error("ws3-fca@2.0.1 API timed out: " + method)), timeoutMs);
    function finish(error, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value ?? null);
    }
    const callback = (error, value) => finish(error, value);
    try {
      const result = Reflect.apply(api[method], api, [...args, callback]);
      if (result && typeof result.then === "function") {
        result.then(value => finish(null, value), error => finish(error));
      } else if (result !== undefined) {
        // A synchronous value is an explicit completion. An undefined return
        // is not: callback APIs (including rest-argument wrappers) must settle
        // through their callback or time out rather than report false success.
        finish(null, result);
      }
    } catch (error) {
      finish(error);
    }
  });
}

function createWs3FcaLegacyApiAdapter(api) {
  if (!api || (typeof api !== "object" && typeof api !== "function")) {
    throw new TypeError("A ws3-fca@2.0.1 API object is required.");
  }
  if (typeof api.sendMessage !== "function") {
    throw new TypeError("ws3-fca@2.0.1 sendMessage is unavailable.");
  }
  if (api.__eclipseFcaEngineVersion === "2.0.1") return api;

  const legacySendMessage = api.sendMessage;
  return new Proxy(api, {
    get(target, property) {
      if (property === "__eclipseFcaEngineVersion") return "2.0.1";
      if (property === "gcmember" && typeof target.gcmember !== "function") {
        if (typeof target.addUserToGroup !== "function" || typeof target.removeUserFromGroup !== "function") {
          return undefined;
        }
        return async function gcmember(action, userIDs, threadID) {
          const normalizedAction = String(action || "").toLowerCase();
          if (!["add", "remove"].includes(normalizedAction)) throw new TypeError("Legacy group membership action must be add or remove.");
          const ids = Array.isArray(userIDs) ? userIDs.map(String) : [String(userIDs || "")];
          if (!ids.length || ids.some(id => !id)) throw new TypeError("Legacy group membership requires at least one user ID.");
          const groupID = String(threadID || "");
          if (!groupID) throw new TypeError("Legacy group membership requires a thread ID.");
          const method = normalizedAction === "add" ? "addUserToGroup" : "removeUserFromGroup";
          // ws3-fca@2.0.1 exposes one user ID per call for both operations.
          // Process batches sequentially so a partial failure is surfaced and
          // no later member operation is silently skipped or reordered.
          for (const id of ids) await invokeLegacy(target, method, [id, groupID]);
          return { type: "gc_member_update", action: normalizedAction, userIDs: ids, threadID: groupID };
        };
      }
      if (property === "gcrule" && typeof target.gcrule !== "function") {
        if (typeof target.changeAdminStatus !== "function") return undefined;
        return async function gcrule(action, userID, threadID) {
          const normalizedAction = String(action || "").toLowerCase();
          if (!["admin", "unadmin"].includes(normalizedAction)) throw new TypeError("Legacy group-admin action must be admin or unadmin.");
          const targetID = String(userID || "");
          const groupID = String(threadID || "");
          if (!targetID || !groupID) throw new TypeError("Legacy group-admin changes require user and thread IDs.");
          await invokeLegacy(target, "changeAdminStatus", [groupID, [targetID], normalizedAction === "admin"]);
          return { type: "gc_rule_update", action: normalizedAction, userID: targetID, threadID: groupID };
        };
      }
      if (property === "sendTypingIndicator" && typeof target.sendTypingIndicator === "function") {
        return (sendTyping, threadID, callback) => {
          const pending = invokeLegacy(target, "sendTypingIndicator", [Boolean(sendTyping), String(threadID)]);
          if (typeof callback === "function") pending.then(value => callback(null, value), callback);
          return pending;
        };
      }
      if (property === "setMessageReaction" && typeof target.setMessageReaction === "function") {
        return (reaction, messageID, callback) => {
          const pending = invokeLegacy(target, "setMessageReaction", [reaction, String(messageID)]);
          if (typeof callback === "function") pending.then(value => callback(null, value), callback);
          return pending;
        };
      }
      if (property === "setMessageReactionMqtt" && typeof target.setMessageReactionMqtt === "function") {
        return (reaction, messageID, threadID, callback) => {
          const pending = invokeLegacy(target, "setMessageReactionMqtt", [reaction, String(messageID), String(threadID)]);
          if (typeof callback === "function") pending.then(value => callback(null, value), callback);
          return pending;
        };
      }
      if (property === "sendMessage") {
        return function sendMessage(message, threadID, replyToMessageID, isSingleUser = false) {
          if (typeof isSingleUser !== "boolean") {
            throw new TypeError("Normalized Messenger send requires an explicit single-user boolean.");
          }
          return Reflect.apply(legacySendMessage, target, [
            message,
            threadID,
            undefined,
            replyToMessageID,
            !isSingleUser,
          ]);
        };
      }

      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

module.exports = { createWs3FcaLegacyApiAdapter, invokeLegacy };
