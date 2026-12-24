-- Migration: add gift_invitations table for unregistered recipients
-- Issue #723: recipients without a Lumigift account claim their gift through a
-- one-time invitation link carrying a signed JWT (gift ID + recipient phone
-- hash). The invitation expires after 7 days or one successful claim,
-- whichever comes first.

CREATE TABLE IF NOT EXISTS gift_invitations (
  id TEXT PRIMARY KEY,
  gift_id TEXT NOT NULL,
  recipient_phone_hash TEXT NOT NULL,
  recipient_phone TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending, accepted, expired, claimed
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_gift_invitations_gift_id FOREIGN KEY (gift_id) REFERENCES gifts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_gift_invitations_token ON gift_invitations(token);
CREATE INDEX IF NOT EXISTS idx_gift_invitations_gift_id ON gift_invitations(gift_id);
CREATE INDEX IF NOT EXISTS idx_gift_invitations_recipient_phone_hash ON gift_invitations(recipient_phone_hash);

-- At most one claimable invitation per gift. The partial unique index makes a
-- second invitation for the same gift impossible while one is still claimable,
-- which backs the "one successful claim" expiry rule at the database level.
CREATE UNIQUE INDEX IF NOT EXISTS idx_gift_invitations_one_pending_per_gift
  ON gift_invitations (gift_id) WHERE status IN ('pending', 'accepted');

COMMENT ON TABLE gift_invitations IS 'Tracks invitation tokens sent to unregistered recipients for gift claims';
COMMENT ON COLUMN gift_invitations.token IS 'Signed HS256 JWT (claims: giftId, recipient phone hash, jti=row id) used as the one-time claim link token';
COMMENT ON COLUMN gift_invitations.status IS 'Lifecycle: pending -> accepted (after registration) -> claimed (after gift claim). Rows never return to pending.';
COMMENT ON COLUMN gift_invitations.expires_at IS 'Invitation expires 7 days after creation, or on first successful claim';
COMMENT ON COLUMN gift_invitations.recipient_phone IS 'Plaintext E.164 phone retained only until the invitation is claimed or expires, so the OTP SMS can be addressed without a user account';
