ALTER TABLE admin_audit_log
ADD COLUMN IF NOT EXISTS admin_email TEXT;

CREATE INDEX IF NOT EXISTS admin_audit_log_created_at_idx
ON admin_audit_log (created_at DESC);
