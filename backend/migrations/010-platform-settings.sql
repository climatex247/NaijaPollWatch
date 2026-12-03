CREATE TABLE IF NOT EXISTS platform_settings (
    setting_key TEXT PRIMARY KEY,
    setting_value JSONB NOT NULL,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO platform_settings (setting_key, setting_value)
VALUES
    ('platformName', '"Naija Poll Watch"'::jsonb),
    ('announcement', '""'::jsonb),
    ('maintenanceMode', 'false'::jsonb),
    ('registrationEnabled', 'true'::jsonb),
    ('aiEnabled', 'true'::jsonb),
    ('communityEnabled', 'true'::jsonb)
ON CONFLICT (setting_key) DO NOTHING;

CREATE INDEX IF NOT EXISTS admin_audit_log_created_at_idx
ON admin_audit_log (created_at DESC);
