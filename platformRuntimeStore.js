"use strict";

const SUPPORTED_PLATFORMS = Object.freeze(["messenger", "discord"]);

function normalizePlatform(platform) {
  const value = String(platform || "").trim().toLowerCase();
  if (!SUPPORTED_PLATFORMS.includes(value)) {
    throw new TypeError("Unsupported platform. Expected messenger or discord.");
  }
  return value;
}

function createPlatformRuntimeStore(db) {
  if (!db || typeof db.query !== "function") {
    throw new TypeError("A database client with query(sql, params) is required.");
  }

  let schemaReady = null;
  async function ensureSchema() {
    if (!schemaReady) {
      schemaReady = (async () => {
        await db.query(`
          CREATE TABLE IF NOT EXISTS eclipse_platform_runtime_state (
            platform TEXT PRIMARY KEY CHECK (platform IN ('messenger', 'discord')),
            enabled BOOLEAN NOT NULL DEFAULT FALSE,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_by TEXT
          )
        `);
        await db.query(`
          CREATE TABLE IF NOT EXISTS eclipse_platform_identities (
            platform TEXT NOT NULL CHECK (platform IN ('messenger', 'discord')),
            external_user_id TEXT NOT NULL,
            canonical_user_id TEXT NOT NULL,
            metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (platform, external_user_id)
          )
        `);
        await db.query(`
          CREATE INDEX IF NOT EXISTS eclipse_platform_identities_canonical_idx
          ON eclipse_platform_identities (canonical_user_id)
        `);
      })().catch(error => {
        schemaReady = null;
        throw error;
      });
    }
    await schemaReady;
  }

  async function getState(platform) {
    const key = normalizePlatform(platform);
    await ensureSchema();
    const { rows } = await db.query(
      "SELECT platform, enabled, updated_at, updated_by FROM eclipse_platform_runtime_state WHERE platform = $1",
      [key]
    );
    return rows[0] || {
      platform: key,
      enabled: false,
      updated_at: null,
      updated_by: null,
    };
  }

  async function setEnabled(platform, enabled, updatedBy = null) {
    const key = normalizePlatform(platform);
    if (typeof enabled !== "boolean") {
      throw new TypeError("enabled must be a boolean.");
    }
    await ensureSchema();
    const actor = updatedBy == null ? null : String(updatedBy).trim().slice(0, 128) || null;
    const { rows } = await db.query(`
      INSERT INTO eclipse_platform_runtime_state (platform, enabled, updated_at, updated_by)
      VALUES ($1, $2, NOW(), $3)
      ON CONFLICT (platform) DO UPDATE SET
        enabled = EXCLUDED.enabled,
        updated_at = NOW(),
        updated_by = EXCLUDED.updated_by
      RETURNING platform, enabled, updated_at, updated_by
    `, [key, enabled, actor]);
    return rows[0];
  }

  async function listStates() {
    await ensureSchema();
    const { rows } = await db.query(`
      SELECT platform, enabled, updated_at, updated_by
      FROM eclipse_platform_runtime_state
      ORDER BY platform
    `);
    const byPlatform = new Map(rows.map(row => [row.platform, row]));
    return SUPPORTED_PLATFORMS.map(platform => byPlatform.get(platform) || {
      platform, enabled: false, updated_at: null, updated_by: null,
    });
  }

  async function linkIdentity(platform, externalUserId, canonicalUserId, metadata = {}) {
    const key = normalizePlatform(platform);
    const external = String(externalUserId || "").trim();
    const canonical = String(canonicalUserId || "").trim();
    if (!external || !canonical) {
      throw new TypeError("externalUserId and canonicalUserId are required.");
    }
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
      throw new TypeError("metadata must be an object.");
    }
    await ensureSchema();
    const { rows } = await db.query(`
      INSERT INTO eclipse_platform_identities
        (platform, external_user_id, canonical_user_id, metadata, updated_at)
      VALUES ($1, $2, $3, $4::jsonb, NOW())
      ON CONFLICT (platform, external_user_id) DO UPDATE SET
        canonical_user_id = EXCLUDED.canonical_user_id,
        metadata = EXCLUDED.metadata,
        updated_at = NOW()
      RETURNING platform, external_user_id, canonical_user_id, metadata
    `, [key, external, canonical, JSON.stringify(metadata)]);
    return rows[0];
  }

  async function resolveIdentity(platform, externalUserId) {
    const key = normalizePlatform(platform);
    const external = String(externalUserId || "").trim();
    if (!external) return null;
    await ensureSchema();
    const { rows } = await db.query(`
      SELECT platform, external_user_id, canonical_user_id, metadata
      FROM eclipse_platform_identities
      WHERE platform = $1 AND external_user_id = $2
      LIMIT 1
    `, [key, external]);
    return rows[0] || null;
  }

  return Object.freeze({ ensureSchema, getState, setEnabled, listStates, linkIdentity, resolveIdentity });
}

module.exports = { SUPPORTED_PLATFORMS, normalizePlatform, createPlatformRuntimeStore };
