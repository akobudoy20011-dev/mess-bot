-- Additive Discord-only game profiles.
-- Discord IDs are scoped by guild (or a DM scope) and never collide with Messenger IDs.
-- Existing Messenger users/economy/session tables are not altered.
CREATE TABLE IF NOT EXISTS eclipse_discord_game_profiles (
  guild_or_scope_id TEXT NOT NULL,
  discord_user_id TEXT NOT NULL,
  balance BIGINT NOT NULL DEFAULT 100,
  xp BIGINT NOT NULL DEFAULT 0,
  games_played BIGINT NOT NULL DEFAULT 0,
  wins BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (guild_or_scope_id, discord_user_id)
);
