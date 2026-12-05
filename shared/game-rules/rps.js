"use strict";

const vectors = require("./rps-v1.json");
const CHOICES = new Set(vectors.choices);
const WINS_AGAINST = Object.freeze({
  rock: "scissors",
  paper: "rock",
  scissors: "paper",
});

function normalizeChoice(value) {
  const choice = String(value || "").trim().toLowerCase();
  if (!CHOICES.has(choice)) {
    throw new TypeError("choice must be rock, paper, or scissors");
  }
  return choice;
}

function resolveRps(playerChoice, opponentChoice) {
  const player = normalizeChoice(playerChoice);
  const opponent = normalizeChoice(opponentChoice);
  if (player === opponent) return "tie";
  return WINS_AGAINST[player] === opponent ? "win" : "loss";
}

module.exports = Object.freeze({ normalizeChoice, resolveRps });
