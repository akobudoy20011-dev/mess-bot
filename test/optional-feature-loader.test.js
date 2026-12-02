"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadOptionalFeature } = require("../optionalFeatureLoader");

test("loads an available optional feature and preserves fallback exports", () => {
  const feature = loadOptionalFeature(
    "sample",
    () => ({ run: () => "ready" }),
    { run: () => "fallback", stop: () => false },
    { warn() {} }
  );

  assert.equal(feature.run(), "ready");
  assert.equal(feature.stop(), false);
});

test("uses safe fallback exports when an optional module throws", async () => {
  const warnings = [];
  const feature = loadOptionalFeature(
    "sample",
    () => {
      const error = new Error("sensitive internal detail");
      error.code = "MODULE_NOT_FOUND";
      throw error;
    },
    { run: async () => false },
    { warn: message => warnings.push(message) }
  );

  assert.equal(await feature.run(), false);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /MODULE_NOT_FOUND/);
  assert.doesNotMatch(warnings[0], /sensitive internal detail/);
});

test("does not expose arbitrary error codes in optional-feature logs", () => {
  const warnings = [];
  loadOptionalFeature(
    "sample",
    () => {
      const error = new Error("failure");
      error.code = "token=secret-value";
      throw error;
    },
    {},
    { warn: message => warnings.push(message) }
  );

  assert.match(warnings[0], /Error/);
  assert.doesNotMatch(warnings[0], /secret-value/);
});
