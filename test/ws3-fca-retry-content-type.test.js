"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  PATCH_MARKER,
  isMultipartRetryRequest,
  patchClientsSource,
} = require("../scripts/ws3-fca-retry-content-type");

test("retry content-type detection accepts lower-case and parameterized headers", () => {
  assert.equal(isMultipartRetryRequest({
    request: { headers: { "content-type": "multipart/form-data; boundary=abc" } }
  }), true);
});

test("retry content-type detection accepts original-case Axios headers", () => {
  assert.equal(isMultipartRetryRequest({
    request: { headers: { "Content-Type": "multipart/form-data; boundary=abc" } }
  }), true);
});

test("retry content-type detection accepts AxiosHeaders-like get()", () => {
  assert.equal(isMultipartRetryRequest({
    request: { headers: { get: (name) => name === "content-type" ? "multipart/form-data; boundary=abc" : null } }
  }), true);
});

test("retry content-type detection falls back to the multipart formData body", () => {
  assert.equal(isMultipartRetryRequest({ request: { headers: {}, formData: {} } }), true);
});

test("retry content-type detection does not misclassify ordinary form requests", () => {
  assert.equal(isMultipartRetryRequest({
    request: { headers: { "content-type": "application/x-www-form-urlencoded" }, form: {} }
  }), false);
  assert.equal(isMultipartRetryRequest({ request: { headers: {}, form: {} } }), false);
});

test("clients patch is exact, guarded, and idempotent", () => {
  const source = 'function parse(data) {\\n  if (data.request.headers["content-type"].split(";")[0] === "multipart/form-data") {\\n    return true;\\n  }\\n}\\n';
  const patched = patchClientsSource(source);
  assert.match(patched, new RegExp(PATCH_MARKER));
  assert.match(patched, /eclipseIsMultipartRetryRequest\\(data\\)/);
  assert.doesNotMatch(patched, /data\\.request\\.headers\\["content-type"\\]\\.split/);
  assert.equal(patchClientsSource(patched), patched);
});

test("clients patch does not require a strict-mode directive", () => {
  const source = 'function parse(data) {\\n  if (data.request.headers["content-type"].split(";")[0] === "multipart/form-data") {\\n    return true;\\n  }\\n}\\n';
  assert.match(patchClientsSource(source), new RegExp(PATCH_MARKER));
});

test("clients patch refuses unexpected ws3-fca source drift", () => {
  assert.throws(() => patchClientsSource("function parse(data) { return data; }"), /did not match exactly once/);
});
