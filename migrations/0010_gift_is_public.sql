-- Migration 0010: gift public visibility flag (issue #702)
-- Adds is_public column (default false) so senders can explicitly opt in to
-- having their gift card featured on the public /explore page.
-- Recipients' identities are never shown on that page.

ALTER TABLE gifts
  ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT FALSE;

-- Index for fast queries on the explore endpoint (is_public = true only).
CREATE INDEX IF NOT EXISTS idx_gifts_is_public ON gifts (is_public) WHERE is_public = TRUE;
