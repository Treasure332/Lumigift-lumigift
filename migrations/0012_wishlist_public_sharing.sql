-- Migration: wishlist public sharing (Issue #698)
--
-- Wishes are private by default. The owner publishes a wish to get a shareable
-- link; revoking it clears `is_public` and rotates the slug so the old link can
-- never resolve again. Existing rows default to private.

ALTER TABLE wishlists ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN wishlists.is_public IS
  'Set by PATCH /api/v1/wishlists/:slug. The public page and fulfil endpoint '
  'only resolve wishes where this is TRUE. Revoking also rotates the slug.';
