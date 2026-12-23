-- Migration: store the occasion a gift was created for
-- Issue #697: occasion-based gift suggestions and templates

ALTER TABLE gifts ADD COLUMN IF NOT EXISTS occasion TEXT;
