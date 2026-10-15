"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadDataset } = require("./prepare-dataset");

function withDataset(contents, callback) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eclipse-local-lm-"));
  const file = path.join(dir, "train.jsonl");
  fs.writeFileSync(file, contents, "utf8");
  try {
    return callback(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("loads valid JSONL and reports duplicate pairs", () => {
  withDataset(
    [
      JSON.stringify({ input: "yo", response: "reply" }),
      JSON.stringify({ input: "yo", response: "reply" }),
      ""
    ].join("\n"),
    file => {
      const { examples, stats } = loadDataset(file);
      assert.equal(examples.length, 2);
      assert.equal(stats.uniquePairs, 1);
      assert.equal(stats.duplicatePairs, 1);
    }
  );
});

test("rejects malformed JSON with the source line number", () => {
  withDataset('{"input":"yo","response":"reply"}\n{bad json}\n', file => {
    assert.throws(() => loadDataset(file), /Line 2: invalid JSON/);
  });
});

test("rejects missing or blank fields", () => {
  withDataset(JSON.stringify({ input: "  ", response: "" }), file => {
    assert.throws(
      () => loadDataset(file),
      /"input" must be a non-empty string.*"response" must be a non-empty string/s
    );
  });
});
