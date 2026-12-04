-- ECLIPSE unified-platform foundation.
-- Additive only: existing Messenger tables and records remain untouched.
-- Both platform runtimes default OFF until explicitly enabled by an owner.
CREATE TABLE IF NOT EXISTS eclipse_platform_runtime_state (
  platform TEXT PRIMARY KEY CHECK (platform IN ('messenger', 'discord')),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS eclipse_platform_identities (
  platform TEXT NOT NULL CHECK (platform IN ('messenger', 'discord')),
  external_user_id TEXT NOT NULL,
  canonical_user_id TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (platform, external_user_id)
);

CREATE INDEX IF NOT EXISTS eclipse_platform_identities_canonical_idx
  ON eclipse_platform_identities (canonical_user_id);
