-- Approved coordinate register. Only rows in this table can enable map navigation.
CREATE TABLE IF NOT EXISTS public.verified_polling_unit_coordinates (
  state_id TEXT NOT NULL,
  polling_unit_id TEXT NOT NULL,
  polling_unit_code TEXT NOT NULL,
  polling_unit_name TEXT NOT NULL,
  state_name TEXT NOT NULL,
  lga_name TEXT NOT NULL,
  ward_name TEXT NOT NULL,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN 4 AND 14),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN 2 AND 15),
  source_submission_id BIGINT NOT NULL REFERENCES public.polling_unit_coordinate_submissions(id),
  verified_by TEXT NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (state_id, polling_unit_id)
);
