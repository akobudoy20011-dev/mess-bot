const { getCharacter } = require("./characters");

const {
  isAuthorized,
  isPrimaryUser,
  authorizeUser,
  revokeUser,
  getAccessType,
} = require("./access");

const { buildMessages } = require("./prompt");
const { generateReply } = require("./provider");
const { createMessageDebouncer } = require("./message-debounce");
const { correctTypos } = require("./typo-correction");
const { editMessage } = require("../messengerApiCompat");

const aiMessageDebouncer = createMessageDebouncer({
  onError: (error, key) => console.error("[AI DEBOUNCE] Failed for conversation " + key + ":", error?.message || error),
});

const {
  getRelevantMemories,
  saveMemories,
} = require("./memory");

const {
  clearHistory,
  getActiveSession,
  getRecentMessages,
  saveMessage,
  startSession,
  stopSession,
} = require("./history");

const {
  getAdaptationContext,
} = require("./adaptation");

const CHARACTER_ID = "lucien";


function send(api, message, threadID) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, messageInfo) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(messageInfo || null);
    };

    try {
      const result = api.sendMessage(message, threadID, finish);
      if (result && typeof result.then === "function") {
        result.then(value => finish(null, value), finish);
      }
    } catch (error) {
      finish(error);
    }
  });
}

function extractMessageID(messageInfo) {
  if (typeof messageInfo === "string" || typeof messageInfo === "number") {
    return String(messageInfo).trim();
  }
  return String(
    messageInfo?.messageID ||
    messageInfo?.messageId ||
    messageInfo?.message_id ||
    messageInfo?.mid ||
    messageInfo?.id ||
    ""
  ).trim();
}

function scheduleMessageEdit(api, messageID, correctedText) {
  const timer = setTimeout(() => {
    editMessage(api, correctedText, messageID, { timeoutMs: 12000 })
      .then(() => console.log("[AI TYPO] Corrected a detected typo in sent message " + messageID + "."))
      .catch(error => console.warn("[AI TYPO] Could not edit message " + messageID + ":", error?.message || error));
  }, 850);
  timer.unref?.();
}


function getCommand(text) {
  return String(text || "")
    .trim()
    .split(/\s+/)[0]
    .toLowerCase();
}


function getCommandArgument(text) {
  const parts = String(text || "")
    .trim()
    .split(/\s+/);

  return parts.slice(1).join(" ").trim();
}


async function handleAiMessage(
  api,
  event,
  text,
  originalText,
  options = {}
) {
  const normalized = String(
    text || ""
  )
    .trim()
    .toLowerCase();

  const original = String(
    originalText || text || ""
  ).trim();

  const character = getCharacter(
    CHARACTER_ID
  );

  if (!character) {
    console.error(
      "[AI] Character not found:",
      CHARACTER_ID
    );

    return false;
  }

  const threadID = String(
    event.threadID || ""
  ).trim();

  const userID = String(
    event.senderID || ""
  ).trim();

  if (!threadID || !userID) {
    return false;
  }

  const command = getCommand(normalized);

  const isCharacterCommand =
    command ===
    String(character.command || "")
      .trim()
      .toLowerCase();

  /*
   * Character command is intentionally kept as !lucien
   * for compatibility with the existing bot.
   */

  if (isCharacterCommand) {
    if (!isAuthorized(userID)) {
      return true;
    }

    const argument = getCommandArgument(
      original
    ).toLowerCase();

    try {
      /*
       * !lucien off
       */
      if (
        argument === "off" ||
        argument === "stop"
      ) {
        await stopSession(
          character.id,
          threadID,
          userID
        );

        await send(
          api,
          `${character.name} has left the conversation.`,
          threadID
        );

        return true;
      }

      /*
       * !lucien reset
       */
      if (argument === "reset") {
        const conversation =
          await startSession(
            character.id,
            threadID,
            userID
          );

        await clearHistory(
          conversation.id
        );

        await send(
          api,
          "okay, fresh convo 😭",
          threadID
        );

        return true;
      }

      /*
       * !lucien allow USER_ID
       *
       * Only the primary user can authorize
       * another Messenger account.
       */
      if (
        argument.startsWith("allow ")
      ) {
        if (!isPrimaryUser(userID)) {
          return true;
        }

        const targetID = argument
          .slice("allow ".length)
          .trim();

        if (!targetID) {
          await send(
            api,
            "give me the messenger id 😭",
            threadID
          );

          return true;
        }

        authorizeUser(targetID);

        await send(
          api,
          "okay, they can talk to me now",
          threadID
        );

        return true;
      }

      /*
       * !lucien revoke USER_ID
       */
      if (
        argument.startsWith("revoke ")
      ) {
        if (!isPrimaryUser(userID)) {
          return true;
        }

        const targetID = argument
          .slice("revoke ".length)
          .trim();

        if (!targetID) {
          await send(
            api,
            "give me the messenger id 😭",
            threadID
          );

          return true;
        }

        revokeUser(targetID);

        await send(
          api,
          "done",
          threadID
        );

        return true;
      }

      /*
       * !lucien
       */
      if (!argument) {
        const conversation =
          await startSession(
            character.id,
            threadID,
            userID
          );

        const existing =
          await getRecentMessages(
            conversation.id,
            1
          );

        if (!existing.length) {
          await saveMessage(
            conversation.id,
            "assistant",
            character.greeting
          );
        }

        await send(
          api,
          existing.length
            ? `${character.name} is already here.`
            : character.greeting,
          threadID
        );

        return true;
      }

      await send(
        api,
        "use !lucien, !lucien reset, or !lucien off",
        threadID
      );

      return true;

    } catch (error) {
      console.error(
        "[AI] Character session command failed:",
        error
      );

      await send(
        api,
        "wait something broke 😭",
        threadID
      ).catch(() => {});

      return true;
    }
  }


  /*
   * Ignore normal bot commands.
   */
  if (normalized.startsWith("!")) {
    return false;
  }


  /*
   * User must have access before the AI
   * responds to normal messages.
   */
  if (!isAuthorized(userID)) {
    return false;
  }


  /*
   * Find the active character conversation.
   */
  const session =
    await getActiveSession(
      character.id,
      threadID,
      userID
    );


  /*
   * The character only responds when its
   * conversation session is active.
   */
  if (!session) {
    return false;
  }

  // Coalesce rapid consecutive messages from this sender in this thread.
  // Commands are handled above and never wait in this conversational buffer.
  if (options.bypassDebounce !== true) {
    const debounceKey = threadID + ":" + userID;
    aiMessageDebouncer.enqueue(
      debounceKey,
      {
        event,
        text: original,
        originalText: original,
        messageID: event.messageID,
      },
      (batch) => handleAiMessage(
        api,
        {
          ...batch.event,
          body: batch.originalText,
          messageID: batch.event?.messageID || batch.messageIDs?.[batch.messageIDs.length - 1],
        },
        batch.text,
        batch.originalText,
        { bypassDebounce: true }
      )
    );
    return true;
  }


  try {
    /*
     * Load recent conversation history.
     */
    const history =
      await getRecentMessages(
        session.conversation_id,
        12
      );


    /*
     * Load relevant long-term memories.
     */
    const memories =
      await getRelevantMemories(
        character.id,
        threadID,
        userID,
        12
      );


    /*
     * ========================================================
     * PRIVATE AI ADAPTATION
     * ========================================================
     *
     * The adaptation profile belongs to the BOT OWNER.
     *
     * This means:
     *
     * OWNER trains the AI
     *        ↓
     * adaptation.js learns communication patterns
     *        ↓
     * Neon stores the learned profile
     *        ↓
     * AI loads the profile here
     *        ↓
     * personality/prompt uses it subtly
     *
     * The current user does NOT need to be the owner.
     *
     * The private training data itself is never sent
     * directly to Messenger.
     */

    const ownerID = String(
      process.env.BOT_OWNER_ID || ""
    ).trim();

    let adaptationContext = "";

    if (ownerID) {
      try {
        adaptationContext =
          await getAdaptationContext(
            ownerID
          );
      } catch (adaptationError) {
        console.error(
          "[AI ADAPTATION] Failed to load adaptation:",
          adaptationError
        );

        adaptationContext = "";
      }
    }


    /*
     * Build the final AI prompt.
     *
     * adaptationContext is only a style reference.
     * It must never override the character personality,
     * memories, boundaries, or current conversation context.
     */
    const interactionContext = isPrimaryUser(userID)
      ? [
          "CURRENT PERSON BEING ADDRESSED:",
          "The current Messenger user is Alaiza, the character's primary person.",
          "When replying to Alaiza, affectionate address such as \"baby\" is allowed and should be used naturally when it fits the message.",
          "Do NOT use the random-person roast labels for Alaiza.",
        ].join("\n")
      : [
          "CURRENT PERSON BEING ADDRESSED:",
          "The current Messenger user is not Alaiza.",
          "Do NOT call this person \"baby\" as an affectionate relationship term.",
          "For casual teasing when it fits the conversation, address them naturally with terms such as \"baldie\", \"doggie\", \"cancer cell\", or \"tukmol\".",
          "These are optional conversational labels, not mandatory words in every reply.",
        ].join("\n");

    const messages =
      buildMessages(
        character,
        memories,
        history,
        original,
        adaptationContext,
        interactionContext
      );


    /*
     * Generate response.
     */
    const result =
      await generateReply(messages);


    /*
     * Save the actual conversation.
     */
    await saveMessage(
      session.conversation_id,
      "user",
      original
    );

    const typoCorrection = correctTypos(result.reply, { maxCorrections: 1 });
    const finalReply = typoCorrection.text;

    await saveMessage(
      session.conversation_id,
      "assistant",
      finalReply
    );


    /*
     * Save ONLY meaningful memories.
     */
    if (
      Array.isArray(result.memories) &&
      result.memories.length
    ) {
      await saveMemories(
        character.id,
        threadID,
        userID,
        result.memories
      );
    }


    /*
     * Emotion is currently kept in the
     * provider result for future persistent
     * emotional-state support.
     *
     * We don't expose it to Messenger.
     */
    if (result.emotion) {
      console.log("[AI] Emotion:", {
        userID,
        state: result.emotion.state,
        intensity: result.emotion.intensity,
      });
    }


    /*
     * Send final response.
     */
    const sentMessageInfo = await send(
      api,
      result.reply,
      threadID
    );

    if (typoCorrection.changed) {
      const sentMessageID = extractMessageID(sentMessageInfo);
      if (sentMessageID) {
        scheduleMessageEdit(api, sentMessageID, finalReply);
      } else {
        console.warn("[AI TYPO] A likely typo was detected, but Messenger returned no message ID; edit skipped.");
      }
    }

  } catch (error) {
    console.error(
      "[AI] Response failed:",
      error
    );

    await send(
      api,
      "wait 😭 something went wrong, try again",
      threadID
    ).catch(() => {});
  }

  return true;
}


module.exports = {
  handleAiMessage,
};
