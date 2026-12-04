-- Additive Discord-only game profiles. Discord IDs never collide with Messenger IDs.
CREATE TABLE IF NOT EXISTS eclipse_discord_game_profiles (
  guild_or_scope_id TEXT NOT NULL,
  discord_user_id TEXT NOT NULL,
  balance BIGINT NOT NULL DEFAULT 100,
  xp BIGINT NOT NULL DEFAULT 0,
  games_played BIGINT NOT NULL DEFAULT 0,
  wins BIGINT NOT NULL DEFAULT 0,
  daily_streak INTEGER NOT NULL DEFAULT 0,
  last_daily BIGINT,
  last_work BIGINT,
  rps_streak INTEGER NOT NULL DEFAULT 0,
  loss_streak INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (guild_or_scope_id, discord_user_id)
);

-- Safe for an already-created early Discord profile table.
ALTER TABLE eclipse_discord_game_profiles
  ADD COLUMN IF NOT EXISTS daily_streak INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_daily BIGINT,
  ADD COLUMN IF NOT EXISTS last_work BIGINT,
  ADD COLUMN IF NOT EXISTS rps_streak INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS loss_streak INTEGER NOT NULL DEFAULT 0;


-- Recoverable wagers protect player balances across child-process restarts.
CREATE TABLE IF NOT EXISTS eclipse_discord_game_wagers (
  wager_id TEXT PRIMARY KEY,
  guild_or_scope_id TEXT NOT NULL,
  discord_user_id TEXT NOT NULL,
  amount BIGINT NOT NULL CHECK (amount > 0),
  game TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'settled', 'refunded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS eclipse_discord_game_wagers_pending_idx
  ON eclipse_discord_game_wagers (state, created_at)
  WHERE state = 'pending';
