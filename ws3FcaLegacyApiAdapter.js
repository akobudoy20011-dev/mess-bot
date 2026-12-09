"use strict";

/**
 * Normalize ws3-fca@2.0.1 to the 3.5.2 API shape used by ECLIPSE.
 * The legacy sendMessage signature is:
 *   sendMessage(message, threadID, callback, replyToMessageID, isGroup)
 * The current signature is:
 *   sendMessage(message, threadID, replyToMessageID, isSingleUser)
 */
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
          if (normalizedAction === "add") {
            await Reflect.apply(target.addUserToGroup, target, [ids, groupID]);
          } else {
            for (const id of ids) await Reflect.apply(target.removeUserFromGroup, target, [id, groupID]);
          }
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
          await Reflect.apply(target.changeAdminStatus, target, [groupID, [targetID], normalizedAction === "admin"]);
          return { type: "gc_rule_update", action: normalizedAction, userID: targetID, threadID: groupID };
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

module.exports = { createWs3FcaLegacyApiAdapter };
