"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
const start = source.indexOf('"/api/dashboard/commands/execute"');
const end = source.indexOf('"/api/dashboard/preferences/reaction"', start);
assert(start >= 0 && end > start, "dashboard command route must be registered");
const route = source.slice(start, end);

assert(/async\s*\(req,\s*res\)\s*=>/.test(route), "command route must await processing");
assert(route.includes('new Set(["!help", "!ping", "!rpg help"])'), "only the UI-supported low-risk commands should be allowed");
assert(/await\s+handleMessage\(activeMessengerApi/.test(route), "command execution must await the actual message pipeline");
assert(route.includes('return res.status(500).json({ ok: false, error: "Command execution failed.'), "handler failures must be reported to the dashboard");
assert(!/void\s+handleMessage\(activeMessengerApi/.test(route), "do not acknowledge a command before the message pipeline settles");

console.log("Dashboard command dispatch contract checks passed");
