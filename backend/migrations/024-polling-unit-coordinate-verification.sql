-- Member-submitted polling-unit coordinate evidence and administrator review.
CREATE TABLE IF NOT EXISTS public.polling_unit_coordinate_submissions (
  id BIGSERIAL PRIMARY KEY,
  polling_unit_id TEXT NOT NULL,
  polling_unit_code TEXT NOT NULL,
  polling_unit_name TEXT NOT NULL,
  state_id TEXT NOT NULL,
  state_name TEXT NOT NULL,
  lga_name TEXT NOT NULL,
  ward_name TEXT NOT NULL,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN 4 AND 14),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN 2 AND 15),
  evidence_url TEXT,
  source_description TEXT NOT NULL CHECK (char_length(source_description) BETWEEN 10 AND 2000),
  submitted_by TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected')),
  review_notes TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pu_coordinate_submissions_queue
  ON public.polling_unit_coordinate_submissions(status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_pu_coordinate_submissions_unit
  ON public.polling_unit_coordinate_submissions(state_id, polling_unit_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pu_coordinate_submissions_one_pending
  ON public.polling_unit_coordinate_submissions(state_id, polling_unit_id)
  WHERE status = 'pending';
