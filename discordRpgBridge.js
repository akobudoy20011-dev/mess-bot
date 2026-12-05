"use strict";

function createDiscordRpgBridge({
  handleRpgCommand,
  handleAiMessage,
  getTriggerReply,
  pickJaidenAutoTargetLine,
  normalSpamLines = [],
  dogmodeLines = [],
  handleRpgCharacterMessage,
  matchesRpgCharacterCommand,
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
    if (!event) return false;
    if (event.type === "rpg_visibility") {
      const requestId = String(event.request_id || "");
      const userId = String(event.user_id || "");
      const command = String(event.command || "").trim();
      const rpgText = command.startsWith("!") ? command : "!rpg " + command;
      const senderID = "discord:" + userId;
      const ephemeral = Boolean(
        matchesRpgCharacterCommand(rpgText) ||
        isSpecialPlayer(senderID) ||
        isEclipseAdmin(senderID)
      );
      sendToChild({
        type: "rpg_visibility_response",
        request_id: requestId,
        ephemeral,
      });
      return true;
    }
    if (event.type === "jaiden_command") {
      const requestId = String(event.request_id || "");
      try {
        if (typeof pickJaidenAutoTargetLine !== "function") {
          throw new Error("Jaiden Target line engine is unavailable.");
        }
        const guildId = String(event.guild_id || "");
        const channelId = String(event.channel_id || "");
        const targetName = String(event.target_name || "").trim().slice(0, 80);
        const context = String(event.context || "general").trim().toLowerCase();
        if (!guildId || !channelId || !targetName) throw new Error("A server, channel, and target are required.");
        const message = pickJaidenAutoTargetLine({
          threadId: `discord:guild:${guildId}:channel:${channelId}`,
          targetName,
          context,
          useCustomPools: true,
        });
        sendToChild({ type: "jaiden_response", request_id: requestId, ok: true, message });
        return true;
      } catch (error) {
        logger.warn?.("[ECLIPSE JAIDEN] Discord command failed:", error?.message || error);
        sendToChild({
          type: "jaiden_response", request_id: requestId, ok: false,
          error: String(error?.message || "Jaiden Target failed.").slice(0, 300),
        });
        return true;
      }
    }
    if (event.type === "banat_incoming_message") {
      const requestId = String(event.request_id || "");
      try {
        if (typeof getTriggerReply !== "function") return false;
        const rawText = String(event.message || "").trim();
        if (!rawText || rawText.length > 2000) return false;
        const guildId = String(event.guild_id || "");
        const channelId = String(event.channel_id || "");
        const userId = String(event.user_id || "");
        if (!guildId || !channelId || !userId) return false;
        const threadID = `discord:guild:${guildId}:channel:${channelId}`;
        const senderID = `discord:${userId}`;
        const eventForTrigger = {
          threadID,
          senderID,
          body: rawText,
          messageID: String(event.message_id || ""),
          mentions: {},
          messageReply: event.reply_user_id ? { senderID: "discord:" + String(event.reply_user_id) } : null,
          isGroup: true,
        };
        const api = {
          getUserInfo(_id, callback) {
            if (typeof callback === "function") callback(null, []);
            return Promise.resolve([]);
          },
        };
        const reply = await getTriggerReply(rawText, senderID, threadID, api, eventForTrigger);
        if (reply) {
          sendToChild({
            type: "banat_message_response",
            request_id: requestId,
            message: String(reply).slice(0, 1900),
            channel_id: channelId,
          });
        } else {
          sendToChild({ type: "banat_message_response", request_id: requestId, message: "", channel_id: channelId });
        }
        return true;
      } catch (error) {
        logger.warn?.("[ECLIPSE BANAT] Trigger handler failed:", error?.message || error);
        sendToChild({ type: "banat_message_response", request_id: requestId, message: "", error: true });
        return true;
      }
    }
    if (event.type === "banat_command") {
      const requestId = String(event.request_id || "");
      const respond = payload => sendToChild({
        type: "banat_response",
        request_id: requestId,
        ...payload,
      });
      try {
        const mode = String(event.mode || "").trim().toLowerCase();
        const displayName = String(event.display_name || "Discord Player").trim().slice(0, 80);
        let message = "";
        const count = Math.max(1, Math.min(200, Number(event.count) || (mode === "normal" ? 100 : 200)));
        let messages = [];
        if (mode === "normal") {
          if (!Array.isArray(normalSpamLines) || !normalSpamLines.length) {
            throw new Error("The Normal Spam reply pool is unavailable.");
          }
          if (count > 100) throw new Error("Normal Spam is limited to 100 lines per run.");
          const pool = normalSpamLines.slice();
          for (let i = pool.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [pool[i], pool[j]] = [pool[j], pool[i]];
          }
          messages = pool.slice(0, count).map(line => String(line || ""));
        } else if (mode === "dogmode") {
          if (!Array.isArray(dogmodeLines) || !dogmodeLines.length) {
            throw new Error("The Dogmode reply pool is unavailable.");
          }
          const pool = dogmodeLines.slice();
          for (let i = pool.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [pool[i], pool[j]] = [pool[j], pool[i]];
          }
          messages = pool.slice(0, Math.min(count, 200)).map(line => String(line || "") + " -" + displayName);
        } else if (mode === "custom") {
          message = String(event.text ?? "");
          if (!message.trim()) throw new Error("Custom Text cannot be empty.");
          if (message.length > 1800) throw new Error("Custom Text must be 1,800 characters or fewer.");
          messages = [message];
        } else {
          throw new Error("Choose Normal Spam, Dogmode, or Custom Text.");
        }
        await respond({ ok: true, messages });
        return true;
      } catch (error) {
        logger.error?.("[ECLIPSE BANAT] Discord command failed:", error?.message || error);
        await respond({ ok: false, error: String(error?.message || "Banat mode failed.").slice(0, 300) });
        return true;
      }
    }
    if (event.type === "ai_command") {
      const requestId = String(event.request_id || "");
      const respond = payload => sendToChild({
        type: "ai_response",
        request_id: requestId,
        ...payload,
      });
      try {
        if (typeof handleAiMessage !== "function") {
          throw new Error("The Messenger AI handler is not configured.");
        }
        const prompt = String(event.message || "").trim();
        if (!prompt || prompt.length > 1000) {
          throw new Error("Enter an AI message (maximum 1,000 characters).");
        }
        const guildId = String(event.guild_id || "");
        const channelId = String(event.channel_id || "");
        const userId = String(event.user_id || "");
        if (!channelId || !userId) throw new Error("Discord channel and player IDs are required.");
        const threadID = guildId ? `discord:guild:${guildId}` : `discord:dm:${channelId}`;
        const senderID = `discord:${userId}`;
        const command = prompt.startsWith("!") ? prompt : "!lucien " + prompt;
        const eventForAi = {
          threadID,
          senderID,
          body: command,
          messageID: "discord:" + requestId,
          mentions: {},
          isGroup: Boolean(guildId),
        };
        const messages = [];
        const api = {
          sendMessage(message, _threadId, callback) {
            messages.push(typeof message === "string"
              ? message
              : String(message?.body || message?.text || JSON.stringify(message)));
            if (typeof callback === "function") callback(null);
            return Promise.resolve({ sent: true });
          },
        };
        const handled = await handleAiMessage(api, eventForAi, command, command);
        await respond({
          ok: true,
          handled: Boolean(handled),
          ephemeral: true,
          messages: messages.length ? messages : ["No response was generated. Check AI access and provider configuration."],
        });
        return true;
      } catch (error) {
        logger.error?.("[ECLIPSE AI] Discord command failed:", error?.message || error);
        await respond({
          ok: false,
          ephemeral: true,
          error: String(error?.message || "The AI command could not be completed.").slice(0, 500),
          messages: [],
        });
        return true;
      }
    }
    if (event.type !== "rpg_command") return false;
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
      if (/^!rpg(?:\s|$)/i.test(rpgText) &&
          (isSpecialPlayer(senderID) || isEclipseAdmin(senderID))) {
        const rpgArgs = rpgText.trim().split(/\s+/).slice(1);
        const loveQuestHandled = await handleLoveQuestCommand(
          api, threadID, senderID, rpgArgs,
        );
        if (loveQuestHandled) {
          privateResponse = true;
          await respond({ ok: true, handled: true, ephemeral: true, messages });
          return true;
        }
      }

      const handled = await handleRpgCommand(api, eventForRpg, rpgText, rpgText);
      if (/^!rpg\s+explore(?:\s|$)/i.test(rpgText) && isSpecialPlayer(senderID)) {
        privateResponse = Boolean(await discoverLoveQuest(api, threadID, senderID));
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
