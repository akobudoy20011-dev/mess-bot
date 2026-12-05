"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vectors = require("../shared/game-rules/rps-v1.json");
const { normalizeChoice, resolveRps } = require("../shared/game-rules/rps");

test("RPS implementation matches every language-neutral golden vector", () => {
  for (const vector of vectors.outcomes) {
    assert.equal(
      resolveRps(vector.player, vector.opponent),
      vector.result,
      `${vector.player} vs ${vector.opponent}`
    );
  }
});

test("RPS choice normalization is case- and whitespace-tolerant", () => {
  assert.equal(normalizeChoice(" ROCK "), "rock");
  assert.equal(resolveRps(" PAPER ", "rock"), "win");
});

test("RPS rejects invalid choices instead of silently resolving them", () => {
  assert.throws(() => resolveRps("lizard", "rock"), /choice must be/);
  assert.throws(() => resolveRps("rock", null), /choice must be/);
});
