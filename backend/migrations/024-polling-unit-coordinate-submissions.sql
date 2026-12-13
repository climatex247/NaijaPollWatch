-- Store field-submitted polling-unit coordinates separately from the public register.
-- Approval is an auditable admin decision; submitted points never become trusted automatically.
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
  source_description TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected')),
  submitted_by TEXT NOT NULL,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  review_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pu_coordinate_submissions_status_created
  ON public.polling_unit_coordinate_submissions(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pu_coordinate_submissions_unit
  ON public.polling_unit_coordinate_submissions(state_id, polling_unit_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pu_coordinate_submissions_submitter
  ON public.polling_unit_coordinate_submissions(submitted_by, created_at DESC);
