-- Per-guild Discord question cycles, isolated from Messenger trivia state.
CREATE TABLE IF NOT EXISTS eclipse_discord_question_cycles (
  scope_id TEXT NOT NULL,
  game_id TEXT NOT NULL,
  pool TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  used TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  recent TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  current_idx INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (scope_id, game_id)
);
