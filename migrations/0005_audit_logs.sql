-- Migration: add audit logging for financial operations
-- Issue #99: Implement audit logging for all financial operations
-- Issue #649: Structured audit log for all admin actions

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL,
  user_id TEXT,
  gift_id TEXT,
  amount_ngn INTEGER,
  amount_usdc TEXT,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ip_address INET,
  user_agent TEXT,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for common query patterns
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_id ON audit_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_gift_id ON audit_logs(gift_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON audit_logs(timestamp);
CREATE INDEX IF NOT EXISTS idx_audit_logs_event_type ON audit_logs(event_type);

-- Prevent updates and deletes (append-only)
CREATE OR REPLACE RULE audit_logs_no_update AS
  ON UPDATE TO audit_logs
  DO INSTEAD NOTHING;

CREATE OR REPLACE RULE audit_logs_no_delete AS
  ON DELETE TO audit_logs
  DO INSTEAD NOTHING;

-- Enforce immutability at the role level: the application role may only
-- append (INSERT) and read (SELECT) audit logs. UPDATE and DELETE are revoked.
-- The application role is expected to be named "app_user"; if the deployment
-- uses a different role name, adjust or re-run the REVOKE statements for it.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM app_user;
    GRANT INSERT, SELECT ON audit_logs TO app_user;
  END IF;
END
$$;

COMMENT ON TABLE audit_logs IS 'Append-only audit trail for financial and admin operations. Retained for 2 years per docs/privacy-data-retention.md.';
COMMENT ON COLUMN audit_logs.event_type IS 'Type of event: gift_created, payment_received, gift_funded, gift_claimed, gift_cancelled, admin_gift_moderation, admin_role_change, admin_status_override';
COMMENT ON COLUMN audit_logs.metadata IS 'Additional context: payment provider, transaction hashes, error details, admin actor, action, resource type/id, etc.';