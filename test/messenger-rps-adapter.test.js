"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveMessengerRpsRound } = require("../shared/game-rules/messenger-rps-adapter");

test("Messenger adapter preserves its established draw label", () => {
  assert.equal(resolveMessengerRpsRound("rock", "rock"), "draw");
});

test("Messenger adapter uses shared win/loss outcomes", () => {
  assert.equal(resolveMessengerRpsRound("rock", "scissors"), "win");
  assert.equal(resolveMessengerRpsRound("rock", "paper"), "loss");
});

test("Messenger adapter rejects invalid choices through the shared core", () => {
  assert.throws(() => resolveMessengerRpsRound("lizard", "rock"), /choice must be/);
});
