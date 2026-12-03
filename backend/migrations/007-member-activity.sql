CREATE TABLE IF NOT EXISTS member_activity (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL,
    activity_type VARCHAR(60) NOT NULL,
    description TEXT NOT NULL,
    reference_id TEXT,
    metadata JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS member_activity_history_idx
ON member_activity(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS member_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL,
    record_type VARCHAR(60) NOT NULL,
    title VARCHAR(180) NOT NULL,
    details JSONB NOT NULL DEFAULT '{}',
    reference_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS member_records_history_idx
ON member_records(user_id, created_at DESC);
