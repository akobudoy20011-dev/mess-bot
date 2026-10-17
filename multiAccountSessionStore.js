"use strict";

const crypto = require("node:crypto");

function getEncryptionKey(value = process.env.MULTI_ACCOUNT_ENCRYPTION_KEY) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("MULTI_ACCOUNT_ENCRYPTION_KEY must be configured before storing account sessions.");
  }
  const trimmed = value.trim();
  let key;
  if (/^[a-f0-9]{64}$/i.test(trimmed)) key = Buffer.from(trimmed, "hex");
  else key = Buffer.from(trimmed, "base64");
  if (key.length !== 32) {
    throw new Error("MULTI_ACCOUNT_ENCRYPTION_KEY must be 32 bytes encoded as 64 hex characters or base64.");
  }
  return key;
}

function encryptSession(session, key) {
  if (!Array.isArray(session) || session.length === 0) {
    throw new TypeError("Session must be a non-empty appState cookie array.");
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(session), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    version: 1,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

function decryptSession(envelope, key) {
  if (!envelope || envelope.version !== 1) throw new Error("Unsupported encrypted session format.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, "base64")),
    decipher.final(),
  ]);
  const session = JSON.parse(plaintext.toString("utf8"));
  if (!Array.isArray(session) || session.length === 0) throw new Error("Decrypted session has an invalid format.");
  return session;
}

/**
 * PostgreSQL-backed store. The encryption key is intentionally not stored
 * in the database. The caller owns the Pool lifecycle.
 */
class MultiAccountSessionStore {
  constructor({ pool, encryptionKey } = {}) {
    if (!pool || typeof pool.query !== "function") throw new TypeError("A PostgreSQL-compatible pool is required.");
    this.pool = pool;
    this.key = getEncryptionKey(encryptionKey);
  }

  async init() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS messenger_account_sessions (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        status TEXT NOT NULL DEFAULT 'saved',
        session_envelope JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await this.pool.query("CREATE INDEX IF NOT EXISTS messenger_account_sessions_enabled_idx ON messenger_account_sessions (enabled)");
    await this.pool.query("CREATE TABLE IF NOT EXISTS messenger_account_config (account_id TEXT PRIMARY KEY REFERENCES messenger_account_sessions(id) ON DELETE CASCADE, config JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  }

  async save(record, session) {
    if (!record || typeof record.id !== "string" || !record.id.trim()) throw new TypeError("Account ID is required.");
    const envelope = encryptSession(session, this.key);
    await this.pool.query(`
      INSERT INTO messenger_account_sessions
        (id, label, enabled, status, session_envelope, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5::jsonb, COALESCE($6::timestamptz, NOW()), NOW())
      ON CONFLICT (id) DO UPDATE SET
        label = EXCLUDED.label,
        enabled = EXCLUDED.enabled,
        status = EXCLUDED.status,
        session_envelope = EXCLUDED.session_envelope,
        updated_at = NOW()
    `, [record.id, record.label, record.enabled !== false, record.status || "saved", JSON.stringify(envelope), record.createdAt || null]);
  }

  async list() {
    const result = await this.pool.query(`
      SELECT id, label, enabled, status, created_at AS "createdAt"
      FROM messenger_account_sessions ORDER BY created_at ASC, id ASC
    `);
    return result.rows || [];
  }

  async get(id) {
    const result = await this.pool.query(
      "SELECT id, label, enabled, status, created_at AS \"createdAt\" FROM messenger_account_sessions WHERE id = $1",
      [id]
    );
    return result.rows?.[0] || null;
  }

  async getSession(id) {
    const result = await this.pool.query(
      "SELECT session_envelope FROM messenger_account_sessions WHERE id = $1 AND enabled = TRUE",
      [id]
    );
    const envelope = result.rows?.[0]?.session_envelope;
    if (!envelope) return null;
    return decryptSession(typeof envelope === "string" ? JSON.parse(envelope) : envelope, this.key);
  }

  async setStatus(id, status) {
    const allowed = new Set(["saved", "connecting", "connected", "disconnected", "needs_reauth", "error"]);
    if (!allowed.has(status)) throw new TypeError("Invalid account status.");
    await this.pool.query(
      "UPDATE messenger_account_sessions SET status = $2, updated_at = NOW() WHERE id = $1",
      [id, status]
    );
  }

  async setEnabled(id, enabled) {
    await this.pool.query(
      "UPDATE messenger_account_sessions SET enabled = $2, updated_at = NOW() WHERE id = $1",
      [id, Boolean(enabled)]
    );
  }

  async getConfig(id) {
    const result = await this.pool.query("SELECT config FROM messenger_account_config WHERE account_id = $1", [id]);
    return result.rows?.[0]?.config || {};
  }

  async setConfig(id, config) {
    await this.pool.query("INSERT INTO messenger_account_config (account_id, config, updated_at) VALUES ($1, $2::jsonb, NOW()) ON CONFLICT (account_id) DO UPDATE SET config = EXCLUDED.config, updated_at = NOW()", [id, JSON.stringify(config)]);
    return config;
  }

  async remove(id) {
    await this.pool.query("DELETE FROM messenger_account_sessions WHERE id = $1", [id]);
  }
}

module.exports = { MultiAccountSessionStore, getEncryptionKey, encryptSession, decryptSession };
