"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("Facebook login-page responses are not mislabeled as expired cookies", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  const start = source.indexOf("const handleLoginRequiredResponse");
  const end = source.indexOf("const handleLoginInvocationFailure", start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const handler = source.slice(start, end);
  assert.match(handler, /does not prove the supplied fresh session is expired/i);
  assert.match(handler, /checkpoint\/2FA state, proxy routing, and session format/i);
  assert.doesNotMatch(handler, /Those cookies were not accepted; upload a fresh/i);
  assert.doesNotMatch(handler, /pendingFacebookAppState = null/);
});

test("login challenge diagnostics include safe checkpoint and 2FA markers", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  assert.match(source, /checkpoint marker/);
  assert.match(source, /two-factor marker/);
  assert.match(source, /Safe parser diagnostics/);
});
