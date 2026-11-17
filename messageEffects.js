"use strict";

const EMOJIS = Object.freeze(["😂", "😅", "🙌", "🔥", "👀", "✨", "👍", "😆"]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function randomInt(min, max, random = Math.random) {
  return Math.floor(random() * (max - min + 1)) + min;
}

function pick(items, random = Math.random) {
  return items[randomInt(0, items.length - 1, random)];
}

function applyEmojiVariation(text, random = Math.random) {
  if (random() >= 0.45) return text;

  const trailingEmoji = /\\p{Extended_Pictographic}(?:\\uFE0F|\\uFE0E)?(?:\\u200D\\p{Extended_Pictographic}(?:\\uFE0F|\\uFE0E)?) *$/u;
  const match = text.match(trailingEmoji);

  if (match) return text.slice(0, match.index) + pick(EMOJIS, random);
  return text.trimEnd() + " " + pick(EMOJIS, random);
}

function createTypo(text, random = Math.random) {
  const matches = [...text.matchAll(/\\b[A-Za-z]{2,}\\b/g)];
  if (matches.length === 0) return null;

  const selected = pick(matches, random);
  const word = selected[0];
  const position = randomInt(0, word.length - 2, random);
  if (word[position] === word[position + 1]) return null;

  const swapped =
    word.slice(0, position) +
    word[position + 1] +
    word[position] +
    word.slice(position + 2);

  return text.slice(0, selected.index) + swapped + text.slice(selected.index + word.length);
}

function callProxyMethod(api, method, args) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(value ?? null);
    };

    try {
      const result = api[method](...args, finish);
      // The Traffic Governor's queue methods return booleans; completion is
      // reported by the callback after the queued Messenger operation settles.
      if (result === false) {
        // The queue normally reports rejection through the callback. Do not
        // resolve from the enqueue result because it is not delivery evidence.
      }
    } catch (error) {
      finish(error);
    }
  });
}

async function sendMessage(api, threadID, text) {
  if (api.__eclipseTrafficProxy === true) {
    return callProxyMethod(api, "sendMessage", [text, String(threadID)]);
  }

  // Raw ws3-fca 3.5.2 API: sendMessage(message, threadID, replyToMessageID, isSingleUser).
  return api.sendMessage(text, String(threadID));
}

async function editMessage(api, text, messageID) {
  if (api.__eclipseTrafficProxy === true) {
    return callProxyMethod(api, "editMessage", [text, String(messageID)]);
  }
  return api.editMessage(text, String(messageID));
}

async function setTyping(api, threadID, active) {
  if (typeof api.sendTypingIndicator !== "function") return;
  try {
    // ws3-fca 3.5.2 signature: sendTypingIndicator(sendTyping, threadID).
    await api.sendTypingIndicator(Boolean(active), String(threadID));
  } catch (error) {
    // Typing feedback is best-effort and must not prevent message delivery.
  }
}

async function typeFor(api, threadID, durationMs, wait) {
  await setTyping(api, threadID, true);
  await wait(durationMs);
  await setTyping(api, threadID, false);
}

async function sendWithEffects(api, threadID, rawText, options = {}) {
  if (!api || typeof api.sendMessage !== "function") {
    throw new TypeError("A valid ws3-fca API instance with sendMessage is required.");
  }
  if (threadID === undefined || threadID === null || String(threadID).trim() === "") {
    throw new TypeError("threadID is required.");
  }
  if (typeof rawText !== "string" || rawText.trim() === "") {
    throw new TypeError("rawText must be a non-empty string.");
  }

  const random = typeof options._random === "function" ? options._random : Math.random;
  const wait = typeof options._sleep === "function" ? options._sleep : sleep;
  const typoChanceValue = Number(options.typoChance ?? 0.15);
  const typoChance = Number.isFinite(typoChanceValue)
    ? Math.max(0, Math.min(1, typoChanceValue))
    : 0.15;
  const emojiVariation = options.emojiVariation !== false;
  // Typo correction is intentionally opt-in and only enabled when edits exist.
  const correctionDemo = options.correctionDemo === true && typeof api.editMessage === "function";

  const cleanText = emojiVariation
    ? applyEmojiVariation(rawText.trim(), random)
    : rawText.trim();
  const typoText =
    correctionDemo && random() < typoChance
      ? createTypo(cleanText, random)
      : null;

  await typeFor(api, threadID, randomInt(2000, 3500, random), wait);
  await wait(randomInt(1500, 2500, random));

  const secondTypingMs = Math.min(
    4000,
    Math.max(1500, 1500 + Math.ceil(cleanText.length * 12))
  );
  await typeFor(api, threadID, secondTypingMs, wait);

  // Resolve only after the Traffic Governor reports actual delivery, not when
  // it merely accepts the job into its queue.
  const info = await sendMessage(api, threadID, typoText || cleanText);
  if (!typoText || !info?.messageID) return info;

  await wait(randomInt(2000, 3000, random));
  await typeFor(api, threadID, 1500, wait);

  try {
    // Keep the correction on the same message. Never unsend and send a
    // replacement, which could create a second visible message.
    await editMessage(api, cleanText, info.messageID);
  } catch (error) {
    // The original typo remains if Messenger rejects editing; never duplicate.
  }

  return info;
}

module.exports = { sendWithEffects };
