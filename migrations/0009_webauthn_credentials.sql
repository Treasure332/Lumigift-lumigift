-- Migration: WebAuthn (passkey) credentials for biometric sign-in — issue #346
-- The private key never leaves the user's device; only the credential ID and
-- public key are stored server-side.
--
-- Issue #713 hardening:
--   * RP ID binding is recorded per credential so assertions can be validated
--     against the pinned relying party (lumigift.com).
--   * Counter validation state (sign counter + last observed value) is tracked
--     to detect cloned authenticators.
--   * Single-use challenges are tracked in `webauthn_challenges` and marked
--     consumed after verification to prevent replay.

CREATE TABLE IF NOT EXISTS webauthn_credentials (
  id           TEXT PRIMARY KEY,               -- base64url credential ID
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key   BYTEA NOT NULL,
  counter      BIGINT NOT NULL DEFAULT 0,
  transports   TEXT[] NOT NULL DEFAULT '{}',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_webauthn_credentials_user_id ON webauthn_credentials(user_id);

-- Issue #713: RP ID binding + counter validation columns.
ALTER TABLE webauthn_credentials
  ADD COLUMN IF NOT EXISTS rp_id TEXT NOT NULL DEFAULT 'lumigift.com';

ALTER TABLE webauthn_credentials
  ADD COLUMN IF NOT EXISTS last_counter BIGINT NOT NULL DEFAULT 0;

ALTER TABLE webauthn_credentials
  ADD COLUMN IF NOT EXISTS counter_updated_at TIMESTAMPTZ;

-- Counter must never move backwards; a negative value indicates corruption.
ALTER TABLE webauthn_credentials
  DROP CONSTRAINT IF EXISTS webauthn_credentials_counter_non_negative;
ALTER TABLE webauthn_credentials
  ADD CONSTRAINT webauthn_credentials_counter_non_negative CHECK (counter >= 0);

ALTER TABLE webauthn_credentials
  DROP CONSTRAINT IF EXISTS webauthn_credentials_last_counter_non_negative;
ALTER TABLE webauthn_credentials
  ADD CONSTRAINT webauthn_credentials_last_counter_non_negative CHECK (last_counter >= 0);

-- Only the pinned relying party is accepted for stored credentials.
ALTER TABLE webauthn_credentials
  DROP CONSTRAINT IF EXISTS webauthn_credentials_rp_id_pinned;
ALTER TABLE webauthn_credentials
  ADD CONSTRAINT webauthn_credentials_rp_id_pinned CHECK (rp_id = 'lumigift.com');

-- Issue #713: single-use WebAuthn challenges (registration + authentication).
CREATE TABLE IF NOT EXISTS webauthn_challenges (
  challenge    TEXT PRIMARY KEY,               -- base64url challenge value
  user_id      UUID REFERENCES users(id) ON DELETE CASCADE,
  purpose      TEXT NOT NULL,                  -- 'registration' | 'authentication'
  consumed_at  TIMESTAMPTZ,                    -- NULL until verified/consumed
  expires_at   TIMESTAMPTZ NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE webauthn_challenges
  DROP CONSTRAINT IF EXISTS webauthn_challenges_purpose_valid;
ALTER TABLE webauthn_challenges
  ADD CONSTRAINT webauthn_challenges_purpose_valid
  CHECK (purpose IN ('registration', 'authentication'));

CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_user_id
  ON webauthn_challenges(user_id);

CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_expires_at
  ON webauthn_challenges(expires_at);

-- Fast lookup of still-usable challenges for a user/purpose.
CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_active
  ON webauthn_challenges(user_id, purpose)
  WHERE consumed_at IS NULL;
</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>