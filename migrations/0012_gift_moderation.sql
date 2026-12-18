-- Persist reports across application instances and support moderation bans.
CREATE TABLE IF NOT EXISTS gift_reports (
  id TEXT PRIMARY KEY,
  gift_id TEXT NOT NULL,
  reporter_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved')),
  action TEXT CHECK (action IN ('approved', 'removed', 'warned', 'cancelled', 'banned')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  CHECK (
    (status = 'pending' AND action IS NULL AND resolved_at IS NULL)
    OR (status = 'resolved' AND action IS NOT NULL AND resolved_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_gift_reports_pending_reporter_gift
  ON gift_reports (gift_id, reporter_id)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_gift_reports_created_at
  ON gift_reports (created_at DESC);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_banned BOOLEAN NOT NULL DEFAULT FALSE;
