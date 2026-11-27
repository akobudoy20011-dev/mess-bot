"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("message router ignores new events after graceful shutdown begins", () => {
  const index = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  const handler = index.slice(index.indexOf("async function handleMessage("));
  const guard = handler.indexOf("if (shuttingDown) return;");
  const router = handler.indexOf('assertTrafficGovernorApi(api, "MESSAGE ROUTER")');
  assert.ok(guard >= 0, "shutdown guard should exist");
  assert.ok(router > guard, "shutdown guard must run before message-router work");
});
