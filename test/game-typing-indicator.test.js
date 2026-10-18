"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("non-RPG game sends use the shared typing indicator before Messenger send", () => {
  const root = path.join(__dirname, "..");
  const games = fs.readFileSync(path.join(root, "games.js"), "utf8");
  const slots = fs.readFileSync(path.join(root, "slots.js"), "utf8");

  assert.ok(games.includes('require("./typingIndicator")'));
  assert.ok(games.includes("typeBeforeSend("));
  assert.ok(games.includes("gameSendQueue.enqueue(threadID"));
  assert.ok(games.includes("GAME_TYPING_DELAY_MS"));
  assert.ok(games.includes("api.sendMessage(text, threadID"));
  assert.ok(slots.includes('require("./typingIndicator")'));
  assert.ok(slots.includes("typeBeforeSend("));
  assert.ok(slots.includes("gameSendQueue.enqueue(threadID"));
  assert.ok(slots.includes("SLOTS_TYPING_DELAY_MS"));
});
