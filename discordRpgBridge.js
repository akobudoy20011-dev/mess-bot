"use strict";

function createDiscordRpgBridge({
  handleRpgCommand,
  handleRpgCharacterMessage,
  handleLoveQuestCommand,
  isSpecialPlayer,
  isEclipseAdmin,
  discoverLoveQuest,
  db,
  logger = console,
} = {}) {
  if (typeof handleRpgCommand !== "function") {
    throw new TypeError("The Messenger RPG command router is required.");
  }
  if (typeof handleRpgCharacterMessage !== "function" ||
      typeof handleLoveQuestCommand !== "function" ||
      typeof isSpecialPlayer !== "function" ||
      typeof isEclipseAdmin !== "function" ||
      typeof discoverLoveQuest !== "function") {
    throw new TypeError("The complete Messenger RPG character and private-quest handlers are required.");
  }
  if (!db || typeof db.setUserDisplayName !== "function") {
    throw new TypeError("The RPG database adapter is required.");
  }

  return async function onDiscordEvent(event, sendToChild) {
    if (!event || event.type !== "rpg_command") return false;
    const requestId = String(event.request_id || "");
    let privateResponse = false;
    const respond = payload => sendToChild({
      type: "rpg_response",
      request_id: requestId,
      ...payload,
    });

    try {
      if (!requestId) throw new Error("Missing RPG request identifier.");
      const command = String(event.command || "").trim();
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
        sendMessage(message, _threadId, callbackOrReplyToMessageId, _isSingleUser) {
          messages.push(typeof message === "string"
            ? message
            : String(message?.body || message?.text || JSON.stringify(message)));
          if (typeof callbackOrReplyToMessageId === "function") {
            callbackOrReplyToMessageId(null);
          }
          return Promise.resolve({ sent: true });
        },
      };

      // Messenger checks character roleplay before the RPG command router.
      const characterHandled = await handleRpgCharacterMessage(
        api, eventForRpg, rpgText, rpgText,
      );
      if (characterHandled) {
        privateResponse = true;
        await respond({ ok: true, handled: true, ephemeral: true, messages });
        return true;
      }

      // Preserve the private Last Star quest and its exact configured identity
      // gate. Non-authorized players receive no information that it exists.
      if (/^!rpg(?:\\s|$)/i.test(rpgText) &&
          (isSpecialPlayer(senderID) || isEclipseAdmin(senderID))) {
        privateResponse = true;
        const rpgArgs = rpgText.trim().split(/\\s+/).slice(1);
        const loveQuestHandled = await handleLoveQuestCommand(
          api, threadID, senderID, rpgArgs,
        );
        if (loveQuestHandled) {
          await respond({ ok: true, handled: true, ephemeral: true, messages });
          return true;
        }
      }

      const handled = await handleRpgCommand(api, eventForRpg, rpgText, rpgText);
      if (/^!rpg\\s+explore(?:\\s|$)/i.test(rpgText) && isSpecialPlayer(senderID)) {
        privateResponse = true;
        await discoverLoveQuest(api, threadID, senderID);
      }
      if (!handled && messages.length === 0) {
        messages.push("That RPG command is not recognized. Use /rpg command:help.");
      }
      await respond({ ok: true, handled: Boolean(handled) || messages.length > 0, ephemeral: privateResponse, messages });
      return true;
    } catch (error) {
      logger.error?.("[ECLIPSE RPG] Discord command failed:", error?.message || error);
      await respond({
        ok: false,
        ephemeral: privateResponse,
        error: String(error?.message || "The RPG command could not be completed.").slice(0, 500),
        messages: [],
      });
      return true;
    }
  };
}

module.exports = { createDiscordRpgBridge };
