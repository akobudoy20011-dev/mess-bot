"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const { encryptSecret, decryptSecret, getEncryptionKey } = require("../pinterestRoutes");

test("Pinterest token encryption round-trips with AES-256-GCM", () => {
  const previous = process.env.PINTEREST_TOKEN_ENCRYPTION_KEY;
  process.env.PINTEREST_TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString("base64");
  try {
    const secret = "pina_sensitive_access_token";
    const encrypted = encryptSecret(secret);
    assert.notEqual(encrypted, secret);
    assert.equal(decryptSecret(encrypted), secret);
  } finally {
    if (previous === undefined) delete process.env.PINTEREST_TOKEN_ENCRYPTION_KEY;
    else process.env.PINTEREST_TOKEN_ENCRYPTION_KEY = previous;
  }
});

test("Pinterest token encryption rejects a malformed key", () => {
  const previous = process.env.PINTEREST_TOKEN_ENCRYPTION_KEY;
  process.env.PINTEREST_TOKEN_ENCRYPTION_KEY = "not-a-valid-32-byte-key";
  try {
    assert.throws(() => getEncryptionKey(), /exactly 32 bytes/);
  } finally {
    if (previous === undefined) delete process.env.PINTEREST_TOKEN_ENCRYPTION_KEY;
    else process.env.PINTEREST_TOKEN_ENCRYPTION_KEY = previous;
  }
});

test("Pinterest token encryption detects ciphertext tampering", () => {
  const previous = process.env.PINTEREST_TOKEN_ENCRYPTION_KEY;
  process.env.PINTEREST_TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString("base64");
  try {
    const encrypted = encryptSecret("refresh-token");
    const parts = encrypted.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    assert.throws(() => decryptSecret(parts.join(".")));
  } finally {
    if (previous === undefined) delete process.env.PINTEREST_TOKEN_ENCRYPTION_KEY;
    else process.env.PINTEREST_TOKEN_ENCRYPTION_KEY = previous;
  }
});
