-- Migration: TOTP two-factor authentication (issue #635)
--
-- user_totp: one row per user. The shared secret is stored ONLY encrypted
-- (AES-256-GCM, key in TOTP_ENCRYPTION_KEY, bound to the user id) — never in
-- plaintext. enabled_at IS NULL means enrollment started but the first code was
-- not verified yet, so the account is NOT yet protected by 2FA.
-- last_used_step records the most recent accepted 30-second step so a code can
-- never be replayed.
CREATE TABLE IF NOT EXISTS user_totp (
  user_id          UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret_encrypted TEXT NOT NULL,
  enabled_at       TIMESTAMPTZ,
  last_used_step   BIGINT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- user_recovery_codes: single-use backup codes, stored only as keyed
-- HMAC-SHA256 hashes. used_at is set atomically when a code is consumed.
CREATE TABLE IF NOT EXISTS user_recovery_codes (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_recovery_codes_user_hash
  ON user_recovery_codes(user_id, code_hash);
CREATE INDEX IF NOT EXISTS idx_user_recovery_codes_user_unused
  ON user_recovery_codes(user_id) WHERE used_at IS NULL;
