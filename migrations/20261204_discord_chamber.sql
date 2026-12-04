-- Discord-only Last Chamber persistence; Messenger chamber tables are untouched.
CREATE TABLE IF NOT EXISTS eclipse_discord_chamber_sessions (
  id BIGSERIAL PRIMARY KEY,
  scope_id TEXT NOT NULL,
  wallet_scope_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'lobby'
    CHECK (status IN ('lobby', 'active', 'ended', 'cancelled')),
  mode TEXT NOT NULL DEFAULT 'standard'
    CHECK (mode IN ('standard', 'jackpot')),
  host_id TEXT NOT NULL,
  pot BIGINT NOT NULL DEFAULT 0,
  max_players INTEGER NOT NULL DEFAULT 8,
  current_round INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  started_at BIGINT,
  ended_at BIGINT,
  winner_id TEXT
);

ALTER TABLE eclipse_discord_chamber_sessions
  ADD COLUMN IF NOT EXISTS wallet_scope_id TEXT;
UPDATE eclipse_discord_chamber_sessions
  SET wallet_scope_id = scope_id WHERE wallet_scope_id IS NULL;
ALTER TABLE eclipse_discord_chamber_sessions
  ALTER COLUMN wallet_scope_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS eclipse_discord_chamber_one_open
  ON eclipse_discord_chamber_sessions(scope_id)
  WHERE status IN ('lobby', 'active');

CREATE TABLE IF NOT EXISTS eclipse_discord_chamber_players (
  session_id BIGINT NOT NULL
    REFERENCES eclipse_discord_chamber_sessions(id) ON DELETE CASCADE,
  scope_id TEXT NOT NULL,
  discord_user_id TEXT NOT NULL,
  display_name TEXT,
  wager BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'alive',
  turn_order INTEGER,
  payout BIGINT NOT NULL DEFAULT 0,
  survived_rounds INTEGER NOT NULL DEFAULT 0,
  joined_at BIGINT NOT NULL,
  eliminated_at BIGINT,
  PRIMARY KEY (session_id, discord_user_id)
);

CREATE TABLE IF NOT EXISTS eclipse_discord_chamber_rounds (
  id BIGSERIAL PRIMARY KEY,
  session_id BIGINT NOT NULL
    REFERENCES eclipse_discord_chamber_sessions(id) ON DELETE CASCADE,
  round_number INTEGER NOT NULL,
  discord_user_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS eclipse_discord_chamber_rounds_session_idx
  ON eclipse_discord_chamber_rounds(session_id, round_number);
