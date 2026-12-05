"use strict";

function createDiscordRpgBridge({ handleRpgCommand, db, logger = console } = {}) {
  if (typeof handleRpgCommand !== "function") {
    throw new TypeError("The Messenger RPG command router is required.");
  }
  if (!db || typeof db.setUserDisplayName !== "function") {
    throw new TypeError("The RPG database adapter is required.");
  }

  return async function onDiscordEvent(event, sendToChild) {
    if (!event || event.type !== "rpg_command") return false;
    const requestId = String(event.request_id || "");
    const respond = payload => sendToChild({
      type: "rpg_response",
      request_id: requestId,
      ...payload,
    });

    try {
      if (!requestId) throw new Error("Missing RPG request identifier.");
      const command = String(event.command || "").trim().replace(/^!rpg\s*/i, "");
      if (!command || command.length > 500) {
        throw new Error("Enter an RPG command (maximum 500 characters).");
      }
      const rpgText = command.startsWith("!") ? command : `!rpg ${command}`;
      const guildId = String(event.guild_id || "");
      const channelId = String(event.channel_id || "");
      const userId = String(event.user_id || "");
      if (!channelId || !userId) throw new Error("Discord channel and player IDs are required.");

      // One RPG world per Discord server, with a separate DM world. Prefixes
      // prevent collisions with Messenger thread IDs and user IDs.
      const threadID = guildId ? `discord:guild:${guildId}` : `discord:dm:${channelId}`;
      const senderID = `discord:${userId}`;
      const displayName = String(event.display_name || "Discord Player").slice(0, 100);
      await db.setUserDisplayName(threadID, senderID, displayName);

      const targetId = event.target_user_id ? `discord:${String(event.target_user_id)}` : null;
      const mentions = targetId ? { [targetId]: displayName } : {};
      const eventForRpg = {
        threadID,
        senderID,
        body: rpgText,
        mentions,
        messageReply: targetId ? { senderID: targetId } : null,
        isGroup: Boolean(guildId),
      };

      const messages = [];
      const api = {
        sendMessage(message, _threadId, _replyToMessageId, _isSingleUser) {
          messages.push(typeof message === "string"
            ? message
            : String(message?.body || message?.text || JSON.stringify(message)));
          return Promise.resolve({ sent: true });
        },
      };

      const handled = await handleRpgCommand(
        api,
        eventForRpg,
        rpgText,
        rpgText,
      );
      if (!handled && messages.length === 0) {
        messages.push("That RPG command is not recognized. Use /rpg command:help.");
      }
      await respond({ ok: true, handled: Boolean(handled), messages });
      return true;
    } catch (error) {
      logger.error?.("[ECLIPSE RPG] Discord command failed:", error?.message || error);
      await respond({
        ok: false,
        error: String(error?.message || "The RPG command could not be completed.").slice(0, 500),
        messages: [],
      });
      return true;
    }
  };
}

module.exports = { createDiscordRpgBridge };
