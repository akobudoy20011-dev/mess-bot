"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = __dirname;
const DEFAULT_INPUT = path.join(ROOT, "data", "conversations.jsonl");
const DEFAULT_OUTPUT = path.join(ROOT, "data", "train.txt");
const MAX_MESSAGE_CHARS = 4000;
const MAX_MESSAGES_PER_CONVERSATION = 80;

function fail(message) {
  console.error("[local-lm:data] " + message);
  process.exitCode = 1;
}

function normalizeMessage(message, rowNumber, index) {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    throw new Error(`message ${index + 1} must be an object`);
  }

  if (message.role !== "user" && message.role !== "assistant") {
    throw new Error(`message ${index + 1} role must be "user" or "assistant"`);
  }

  if (typeof message.content !== "string") {
    throw new Error(`message ${index + 1} content must be a string`);
  }

  const content = message.content
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();

  if (!content) {
    throw new Error(`message ${index + 1} content cannot be empty`);
  }

  if (content.length > MAX_MESSAGE_CHARS) {
    throw new Error(`message ${index + 1} exceeds ${MAX_MESSAGE_CHARS} characters`);
  }

  // Prevent a message from forging a new role marker in the serialized corpus.
  const safeContent = content
    .replace(/<\|(?:user|assistant|end)\|>/gi, "[role marker]")
    .replace(/\n{3,}/g, "\n\n");

  return { role: message.role, content: safeContent };
}

function normalizeConversation(value, rowNumber) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("row must be a JSON object");
  }

  if (!Array.isArray(value.messages) || value.messages.length < 2) {
    throw new Error('row must contain a "messages" array with at least two turns');
  }

  if (value.messages.length > MAX_MESSAGES_PER_CONVERSATION) {
    throw new Error(`conversation exceeds ${MAX_MESSAGES_PER_CONVERSATION} messages`);
  }

  const messages = value.messages.map((message, index) =>
    normalizeMessage(message, rowNumber, index)
  );

  if (messages[0].role !== "user") {
    throw new Error('conversation must start with role "user"');
  }

  for (let i = 1; i < messages.length; i++) {
    if (messages[i].role === messages[i - 1].role) {
      throw new Error(`roles must alternate (problem at message ${i + 1})`);
    }
  }

  if (messages[messages.length - 1].role !== "assistant") {
    throw new Error('conversation must end with role "assistant"');
  }

  return messages;
}

function serializeConversation(messages) {
  return messages.map(message => {
    const marker = message.role === "user" ? "<|user|>" : "<|assistant|>";
    return marker + "\n" + message.content + "\n";
  }).join("") + "<|end|>";
}

function main() {
  const inputPath = path.resolve(process.argv[2] || DEFAULT_INPUT);
  const outputPath = path.resolve(process.argv[3] || DEFAULT_OUTPUT);

  if (!fs.existsSync(inputPath)) {
    fail(
      `Input dataset not found: ${inputPath}\n` +
      "Create local-lm/data/conversations.jsonl using the schema in local-lm/README.md."
    );
    return;
  }

  const raw = fs.readFileSync(inputPath, "utf8");
  const rows = raw.split(/\n/);
  const seen = new Set();
  const serialized = [];
  let validRows = 0;
  let duplicateRows = 0;
  let rejectedRows = 0;

  for (let i = 0; i < rows.length; i++) {
    const line = rows[i].trim();
    if (!line || line.startsWith("#")) continue;

    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      console.error(`[local-lm:data] Rejected line ${i + 1}: invalid JSON`);
      rejectedRows++;
      continue;
    }

    try {
      const messages = normalizeConversation(parsed, i + 1);
      const canonical = JSON.stringify(messages);

      if (seen.has(canonical)) {
        duplicateRows++;
        continue;
      }

      seen.add(canonical);
      serialized.push(serializeConversation(messages));
      validRows++;
    } catch (error) {
      console.error(`[local-lm:data] Rejected line ${i + 1}: ${error.message}`);
      rejectedRows++;
    }
  }

  if (serialized.length === 0) {
    fail("No valid conversations found; output was not written.");
    return;
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, serialized.join("\n\n") + "\n", "utf8");

  console.log("[local-lm:data] Dataset preparation complete.");
  console.log(`[local-lm:data] Valid conversations: ${validRows}`);
  console.log(`[local-lm:data] Exact duplicates skipped: ${duplicateRows}`);
  console.log(`[local-lm:data] Rejected rows: ${rejectedRows}`);
  console.log(`[local-lm:data] Output: ${outputPath}`);

  if (rejectedRows > 0) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  normalizeConversation,
  serializeConversation,
};
