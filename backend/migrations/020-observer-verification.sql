CREATE TABLE IF NOT EXISTS public.observer_applications (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE,
    application_note VARCHAR(2000),
    status VARCHAR(24) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','under_review','needs_information','approved','rejected','suspended')),
    observer_id VARCHAR(48) UNIQUE,
    reviewed_by TEXT,
    review_note VARCHAR(2000),
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_observer_applications_status
ON public.observer_applications(status, submitted_at DESC);
