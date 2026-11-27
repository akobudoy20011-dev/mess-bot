"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { writeJsonAtomically } = require("../banat-state-store");

function runWriter(targetPath, value) {
  const modulePath = path.resolve(__dirname, "..", "banat-state-store.js");
  const script = [
    'const { writeJsonAtomically } = require(' + JSON.stringify(modulePath) + ');',
    'writeJsonAtomically(process.argv[1], process.argv[2]);',
  ].join("\n");

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", script, targetPath, JSON.stringify(value)], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("exit", code => {
      if (code === 0) resolve();
      else reject(new Error("writer exited " + code + ": " + stderr));
    });
  });
}

test("atomic Banat state writes use collision-free temporary files across processes", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "eclipse-banat-state-"));
  const targetPath = path.join(directory, "state.json");
  try {
    await Promise.all(Array.from({ length: 8 }, (_, writer) =>
      runWriter(targetPath, { writer, payload: "state-" + writer })
    ));

    const persisted = JSON.parse(fs.readFileSync(targetPath, "utf8"));
    assert.equal(Number.isInteger(persisted.writer), true);
    assert.match(persisted.payload, /^state-[0-7]$/);
    assert.deepEqual(fs.readdirSync(directory), ["state.json"]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
