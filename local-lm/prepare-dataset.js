"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DATA_FILE = path.join(__dirname, "data", "train.jsonl");

function loadDataset(file = DATA_FILE) {
  if (!fs.existsSync(file)) {
    throw new Error(
      "Dataset not found. Create local-lm/data/train.jsonl; see local-lm/README.md."
    );
  }

  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  const examples = [];
  const errors = [];
  let nonEmptyLine = 0;

  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index].trim();
    if (!raw) continue;
    nonEmptyLine++;

    let row;
    try {
      row = JSON.parse(raw);
    } catch {
      errors.push(`Line ${index + 1}: invalid JSON`);
      continue;
    }

    if (!row || typeof row !== "object" || Array.isArray(row)) {
      errors.push(`Line ${index + 1}: expected a JSON object`);
      continue;
    }

    const input = typeof row.input === "string" ? row.input.trim() : "";
    const response = typeof row.response === "string" ? row.response.trim() : "";

    if (!input) errors.push(`Line ${index + 1}: "input" must be a non-empty string`);
    if (!response) errors.push(`Line ${index + 1}: "response" must be a non-empty string`);
    if (!input || !response) continue;

    if (input.length > 2000) {
      errors.push(`Line ${index + 1}: input exceeds 2000 characters`);
      continue;
    }
    if (response.length > 1000) {
      errors.push(`Line ${index + 1}: response exceeds 1000 characters`);
      continue;
    }

    examples.push({ input, response });
  }

  if (nonEmptyLine === 0) errors.push("Dataset is empty.");
  if (errors.length) {
    throw new Error("Dataset validation failed:\n- " + errors.join("\n- "));
  }

  const uniquePairs = new Set(
    examples.map(row => row.input.toLowerCase() + "\u0000" + row.response.toLowerCase())
  );

  return {
    examples,
    stats: {
      nonEmptyLines: nonEmptyLine,
      examples: examples.length,
      uniquePairs: uniquePairs.size,
      duplicatePairs: examples.length - uniquePairs.size,
      inputCharacters: examples.reduce((n, row) => n + Array.from(row.input).length, 0),
      responseCharacters: examples.reduce((n, row) => n + Array.from(row.response).length, 0)
    }
  };
}

if (require.main === module) {
  try {
    const { stats } = loadDataset();
    console.log("[LOCAL-LM] Dataset valid.");
    console.log(JSON.stringify(stats, null, 2));
    if (stats.examples < 1000) {
      console.warn(
        "[LOCAL-LM] Small dataset: useful for pipeline testing, not expected to produce strong language generation."
      );
    }
  } catch (error) {
    console.error("[LOCAL-LM]", error.message);
    process.exitCode = 1;
  }
}

module.exports = { loadDataset };
