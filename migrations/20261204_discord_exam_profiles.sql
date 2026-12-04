-- Discord-only exam progress and per-player anti-repeat history.
CREATE TABLE IF NOT EXISTS eclipse_discord_exam_profiles (
  scope_id TEXT NOT NULL,
  discord_user_id TEXT NOT NULL,
  recent_ids TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  exams BIGINT NOT NULL DEFAULT 0,
  passed BIGINT NOT NULL DEFAULT 0,
  best_score INTEGER NOT NULL DEFAULT 0,
  best_percent INTEGER NOT NULL DEFAULT 0,
  questions_answered BIGINT NOT NULL DEFAULT 0,
  correct_answers BIGINT NOT NULL DEFAULT 0,
  last_exam_at BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (scope_id, discord_user_id)
);
