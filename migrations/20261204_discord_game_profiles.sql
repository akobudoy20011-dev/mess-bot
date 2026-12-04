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
