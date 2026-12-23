-- Migration: persist each user's referral code
-- Issue #695: Referral programme — invite links and reward tracking
--
-- Referral codes were generated on request but never stored, so a `?ref=CODE`
-- signup could never resolve to a referrer. The code lives on the user row
-- (one code per user, unique across users).

ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_code TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS users_referral_code_unique
  ON users(referral_code)
  WHERE referral_code IS NOT NULL;
