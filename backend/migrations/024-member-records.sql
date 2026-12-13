-- Store member-submitted records independently while the records API also
-- aggregates election reports, incidents, observations and observer applications.
CREATE TABLE IF NOT EXISTS public.member_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL,
    record_type VARCHAR(80) NOT NULL,
    title VARCHAR(240),
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    reference_id VARCHAR(160),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT member_records_type_not_blank CHECK (length(trim(record_type)) > 0)
);

CREATE INDEX IF NOT EXISTS member_records_user_created_idx
    ON public.member_records (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS member_records_reference_idx
    ON public.member_records (reference_id)
    WHERE reference_id IS NOT NULL;
