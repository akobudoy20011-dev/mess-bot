"use strict";

// Shared durable state for Banat selectors. Uses the same data/ directory as
// Trivia so shuffle-bag progress survives ordinary process restarts when the
// deployment filesystem is persistent.
const fs = require("fs");
const path = require("path");

const STATE_DIR = path.join(__dirname, "data");
const STATE_FILE = path.join(STATE_DIR, "banat-state.json");

function readAll() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function readSection(name, fallback = {}) {
  const all = readAll();
  const value = all[name];
  return value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
}

function writeJsonAtomically(targetPath, content) {
  const temporary = targetPath + "." + process.pid + "." + require("crypto").randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temporary, content, { encoding: "utf8", flag: "wx" });
    fs.renameSync(temporary, targetPath);
  } finally {
    try { fs.unlinkSync(temporary); } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
}

function writeSection(name, value) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const all = readAll();
  all[name] = value && typeof value === "object" ? value : {};
  writeJsonAtomically(STATE_FILE, JSON.stringify(all, null, 2));
}

module.exports = { readSection, writeSection, writeJsonAtomically, STATE_FILE };
