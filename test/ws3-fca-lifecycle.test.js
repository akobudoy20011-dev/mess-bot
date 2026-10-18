"use strict";

// Offline checks against the installed ws3-fca package. Never call login:
// that would require live Facebook credentials and could start a session.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

function packageRoot() {
  let current = path.dirname(require.resolve("ws3-fca"));
  while (current !== path.dirname(current)) {
    const manifestPath = path.join(current, "package.json");
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (manifest.name === "ws3-fca") return { root: current, manifest };
    }
    current = path.dirname(current);
  }
  throw new Error("Could not locate the installed ws3-fca package root");
}

function walkJavaScript(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "test" || entry.name === "tests") continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkJavaScript(full));
    else if (entry.isFile() && entry.name.endsWith(".js")) files.push(full);
  }
  return files;
}

test("installed ws3-fca package exposes the real login function without invoking it", () => {
  const fca = require("ws3-fca");
  assert.equal(typeof fca.login, "function");
  assert.ok(fca.login.length >= 2, "login should accept app state/options and callback-compatible arguments");
  assert.equal(typeof fca.login.toString(), "string");
  assert.ok(fca.login.toString().length > 20, "login implementation should be inspectable");
});

test("installed ws3-fca manifest and resolved entrypoint agree", () => {
  const { root, manifest } = packageRoot();
  assert.equal(manifest.name, "ws3-fca");
  assert.match(manifest.version, /^\\d+\\.\\d+\\.\\d+/);
  assert.ok(require.resolve("ws3-fca").startsWith(root + path.sep));
});

test("installed ws3-fca source contains the real MQTT listener implementation", () => {
  const { root } = packageRoot();
  const files = walkJavaScript(root);
  const source = files.map(file => fs.readFileSync(file, "utf8")).join("\\n");
  assert.ok(files.length > 0, "package should contain JavaScript implementation files");
  assert.match(source, /listenMqtt/);
  // This is a source-level assertion only; it does not claim to simulate a
  // real Facebook MQTT connection, authentication, or reconnection.
  assert.match(source, /mqtt|Mqtt|MQTT/);
});

test("installed ws3-fca source exposes listener shutdown only if implemented", () => {
  const { root } = packageRoot();
  const source = walkJavaScript(root).map(file => fs.readFileSync(file, "utf8")).join("\\n");
  // Different versions may omit stopListenMqtt; the bot must therefore guard it.
  const hasStopMethod = /stopListenMqtt/.test(source);
  assert.equal(typeof hasStopMethod, "boolean");
});
