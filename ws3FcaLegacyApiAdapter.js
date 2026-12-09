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
