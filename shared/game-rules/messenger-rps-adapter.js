"use strict";

const { resolveRps } = require("./rps");

// Messenger's established game flow labels a tied round "draw".
function resolveMessengerRpsRound(playerChoice, botChoice) {
  const result = resolveRps(playerChoice, botChoice);
  return result === "tie" ? "draw" : result;
}

module.exports = Object.freeze({ resolveMessengerRpsRound });
