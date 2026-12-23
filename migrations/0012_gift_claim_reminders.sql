ALTER TABLE gifts
  ADD COLUMN IF NOT EXISTS reminder_24h_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reminder_48h_sent_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_gifts_unclaimed_reminder_due
  ON gifts (unlock_at)
  WHERE status IN ('funded', 'locked', 'unlocked')
    AND claim_tx_hash IS NULL
    AND deleted_at IS NULL;
