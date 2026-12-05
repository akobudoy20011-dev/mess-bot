"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { catalog, validateGameCatalog, getGamesForPlatform, getSharedGames } = require("../shared/game-catalog");

test("the checked-in catalogue satisfies the versioned cross-platform contract", () => {
  assert.deepEqual(validateGameCatalog(catalog), []);
});

test("shared core games are listed for both platforms", () => {
  const shared = getSharedGames().map((game) => game.id);
  for (const id of ["trivia", "rps", "roll", "guess", "coinflip", "blackjack", "slots", "8ball", "riddle", "math", "exam", "daily", "work", "social-chaos", "last-chamber", "rpg"]) {
    assert.ok(shared.includes(id), `${id} should be shared`);
  }
});

test("ported Messenger games are available on both platforms", () => {
  const messenger = new Set(getGamesForPlatform("messenger").map((game) => game.id));
  const discord = new Set(getGamesForPlatform("discord").map((game) => game.id));
  assert.ok(messenger.has("last-chamber"));
  assert.ok(messenger.has("rpg"));
  assert.ok(discord.has("rpg"));
  assert.ok(discord.has("last-chamber"));
  assert.ok(discord.has("social-chaos"));
  assert.ok(messenger.has("social-chaos"));
  assert.equal(catalog.games.some((game) => game.parity === "discord-only"), false);
});

test("catalogue rejects duplicate IDs and parity mismatches", () => {
  const invalid = structuredClone(catalog);
  invalid.games.push({ ...invalid.games[0] });
  invalid.games[1].platforms = ["messenger"];
  const errors = validateGameCatalog(invalid);
  assert.ok(errors.some((error) => error.includes("duplicated")));
  assert.ok(errors.some((error) => error.includes("does not match parity")));
});

test("unknown platform queries fail instead of returning an empty catalogue", () => {
  assert.throws(() => getGamesForPlatform("facebook"), /Unsupported platform/);
});
