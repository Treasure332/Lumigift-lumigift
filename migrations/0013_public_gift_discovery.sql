-- Senders must explicitly opt gifts into discovery; existing gifts stay private.
ALTER TABLE gifts
  ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_gifts_public_discovery
  ON gifts (status, theme_id, created_at DESC)
  WHERE is_public = TRUE AND deleted_at IS NULL;
