-- Migration: user preferences JSON column (Issue #706)
--
-- Stores per-user UI preferences (currently `theme`: 'dark' | 'light') so they
-- follow the account across devices. Written via PATCH /api/v1/users/me.

ALTER TABLE users ADD COLUMN IF NOT EXISTS preferences JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN users.preferences IS
  'Per-user UI preferences as JSON, e.g. {"theme":"dark"}. Written by PATCH /api/v1/users/me. '
  'Absent keys mean "no preference stored".';
