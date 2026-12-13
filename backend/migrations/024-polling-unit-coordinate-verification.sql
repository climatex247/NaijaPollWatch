-- Track member-submitted polling-unit coordinates separately from the public mirror.
CREATE TABLE IF NOT EXISTS public.polling_unit_coordinate_reviews (
  id BIGSERIAL PRIMARY KEY,
  state_id SMALLINT NOT NULL CHECK (state_id BETWEEN 1 AND 37),
  polling_unit_id TEXT NOT NULL,
  polling_unit_code TEXT NOT NULL,
  polling_unit_name TEXT NOT NULL,
  state_name TEXT NOT NULL,
  lga_name TEXT NOT NULL,
  ward_name TEXT NOT NULL,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN 4 AND 14),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN 2 AND 15),
  evidence_description TEXT NOT NULL CHECK (char_length(evidence_description) BETWEEN 10 AND 2000),
  evidence_url TEXT,
  submitted_by TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected')),
  review_note TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pu_coordinate_reviews_queue
  ON public.polling_unit_coordinate_reviews(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pu_coordinate_reviews_unit
  ON public.polling_unit_coordinate_reviews(state_id, polling_unit_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pu_coordinate_reviews_one_pending
  ON public.polling_unit_coordinate_reviews(state_id, polling_unit_id)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS public.verified_polling_unit_coordinates (
  state_id SMALLINT NOT NULL CHECK (state_id BETWEEN 1 AND 37),
  polling_unit_id TEXT NOT NULL,
  polling_unit_code TEXT NOT NULL,
  polling_unit_name TEXT NOT NULL,
  state_name TEXT NOT NULL,
  lga_name TEXT NOT NULL,
  ward_name TEXT NOT NULL,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN 4 AND 14),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN 2 AND 15),
  source_review_id BIGINT NOT NULL REFERENCES public.polling_unit_coordinate_reviews(id),
  verified_by TEXT NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (state_id, polling_unit_id)
);
