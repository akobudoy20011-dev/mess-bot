"use strict";

const catalog = require("./game-catalog.json");
const VALID_PLATFORMS = new Set(["messenger", "discord"]);
const VALID_PARITY = new Set(["shared", "messenger-only", "discord-only"]);

function validateGameCatalog(value) {
  const errors = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return ["catalog must be an object"];
  }
  if (value.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (value.catalogId !== "eclipse-games") errors.push("catalogId must be eclipse-games");
  if (!Array.isArray(value.games) || value.games.length === 0) {
    errors.push("games must be a non-empty array");
    return errors;
  }
  const ids = new Set();
  for (const [index, game] of value.games.entries()) {
    const prefix = `games[${index}]`;
    if (!game || typeof game !== "object" || Array.isArray(game)) {
      errors.push(`${prefix} must be an object`);
      continue;
    }
    if (typeof game.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(game.id)) {
      errors.push(`${prefix}.id is invalid`);
    } else if (ids.has(game.id)) {
      errors.push(`${prefix}.id is duplicated: ${game.id}`);
    } else {
      ids.add(game.id);
    }
    for (const field of ["name", "category"]) {
      if (typeof game[field] !== "string" || !game[field].trim()) {
        errors.push(`${prefix}.${field} must be a non-empty string`);
      }
    }
    if (!VALID_PARITY.has(game.parity)) errors.push(`${prefix}.parity is invalid`);
    if (!Array.isArray(game.platforms) || game.platforms.length === 0) {
      errors.push(`${prefix}.platforms must be a non-empty array`);
      continue;
    }
    if (new Set(game.platforms).size !== game.platforms.length) {
      errors.push(`${prefix}.platforms contains duplicates`);
    }
    for (const platform of game.platforms) {
      if (!VALID_PLATFORMS.has(platform)) errors.push(`${prefix}.platforms contains unsupported platform: ${platform}`);
    }
    const expected = game.parity === "shared"
      ? ["discord", "messenger"]
      : game.parity === "messenger-only"
        ? ["messenger"]
        : ["discord"];
    if (Array.isArray(game.platforms) && [...game.platforms].sort().join(",") !== expected.sort().join(",")) {
      errors.push(`${prefix}.platforms does not match parity ${game.parity}`);
    }
  }
  return errors;
}

function getGamesForPlatform(platform, source = catalog) {
  if (!VALID_PLATFORMS.has(platform)) throw new TypeError(`Unsupported platform: ${platform}`);
  return source.games.filter((game) => game.platforms.includes(platform));
}

function getSharedGames(source = catalog) {
  return source.games.filter((game) => game.platforms.includes("messenger") && game.platforms.includes("discord"));
}

module.exports = Object.freeze({
  catalog,
  validateGameCatalog,
  getGamesForPlatform,
  getSharedGames,
});
