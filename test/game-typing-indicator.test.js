"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("non-RPG game sends use the shared typing indicator before Messenger send", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "games.js"), "utf8");
  assert.match(source, /require\("\.\/typingIndicator"\)/);
  assert.match(source, /return typeBeforeSend\(/);
  assert.match(source, /GAME_TYPING_DELAY_MS/);
  assert.match(source, /api\.sendMessage\(text, threadID/);
});
