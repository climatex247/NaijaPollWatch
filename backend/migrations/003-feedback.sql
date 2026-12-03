CREATE TABLE IF NOT EXISTS member_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL,
    category VARCHAR(30) NOT NULL
        CHECK (category IN ('suggestion', 'complaint', 'bug', 'experience', 'other')),
    subject VARCHAR(160) NOT NULL,
    message TEXT NOT NULL CHECK (char_length(message) BETWEEN 5 AND 5000),
    status VARCHAR(20) NOT NULL DEFAULT 'submitted'
        CHECK (status IN ('submitted', 'reviewing', 'responded', 'closed')),
    admin_response TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS member_feedback_user_idx
ON member_feedback(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS member_feedback_status_idx
ON member_feedback(status, created_at DESC);
