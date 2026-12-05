"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

test("private Last Star access accepts configured Messenger and namespaced Discord IDs only", () => {
  const previous = process.env.SPECIAL_PLAYER_ID;
  const modulePath = require.resolve("../rpg/love-quest");
  const previousModule = require.cache[modulePath];
  try {
    process.env.SPECIAL_PLAYER_ID = "messenger-player-1,123456789012345678";
    delete require.cache[modulePath];
    const quest = require("../rpg/love-quest");
    assert.equal(quest.isSpecialPlayer("messenger-player-1"), true);
    assert.equal(quest.isSpecialPlayer("discord:123456789012345678"), true);
    assert.equal(quest.isSpecialPlayer("discord:999999999999999999"), false);
    assert.equal(quest.isSpecialPlayer("another-messenger-player"), false);
  } finally {
    if (previous === undefined) delete process.env.SPECIAL_PLAYER_ID;
    else process.env.SPECIAL_PLAYER_ID = previous;
    delete require.cache[modulePath];
    if (previousModule) require.cache[modulePath] = previousModule;
  }
});
