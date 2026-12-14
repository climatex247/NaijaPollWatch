-- Consolidated, idempotent schema for polling-unit coordinate submissions.
-- This migration replaces the two competing 024 definitions from the unmerged PR.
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
  accuracy_m DOUBLE PRECISION CHECK (accuracy_m IS NULL OR (accuracy_m >= 0 AND accuracy_m <= 100000)),
  evidence_url TEXT CHECK (evidence_url IS NULL OR evidence_url ~ '^https://'),
  source_description TEXT NOT NULL CHECK (char_length(btrim(source_description)) BETWEEN 10 AND 2000),
  submitted_by TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected')),
  review_notes TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Upgrade safely if an earlier draft of the submissions table already exists.
ALTER TABLE public.polling_unit_coordinate_submissions
  ADD COLUMN IF NOT EXISTS accuracy_m DOUBLE PRECISION;

DO $
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.polling_unit_coordinate_submissions'::regclass
      AND conname = 'pu_coordinate_source_description_length'
  ) THEN
    ALTER TABLE public.polling_unit_coordinate_submissions
      ADD CONSTRAINT pu_coordinate_source_description_length
      CHECK (char_length(btrim(source_description)) BETWEEN 10 AND 2000);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.polling_unit_coordinate_submissions'::regclass
      AND conname = 'pu_coordinate_accuracy_range'
  ) THEN
    ALTER TABLE public.polling_unit_coordinate_submissions
      ADD CONSTRAINT pu_coordinate_accuracy_range
      CHECK (accuracy_m IS NULL OR (accuracy_m >= 0 AND accuracy_m <= 100000));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.polling_unit_coordinate_submissions'::regclass
      AND conname = 'pu_coordinate_evidence_https'
  ) THEN
    ALTER TABLE public.polling_unit_coordinate_submissions
      ADD CONSTRAINT pu_coordinate_evidence_https
      CHECK (evidence_url IS NULL OR evidence_url ~ '^https://');
  END IF;
END $;

CREATE INDEX IF NOT EXISTS idx_pu_coordinate_submissions_status_created
  ON public.polling_unit_coordinate_submissions(status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_pu_coordinate_submissions_unit
  ON public.polling_unit_coordinate_submissions(state_id, polling_unit_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pu_coordinate_submissions_submitter
  ON public.polling_unit_coordinate_submissions(submitted_by, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pu_coordinate_submissions_one_pending
  ON public.polling_unit_coordinate_submissions(state_id, polling_unit_id)
  WHERE status = 'pending';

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
  source_submission_id BIGINT NOT NULL
    REFERENCES public.polling_unit_coordinate_submissions(id),
  verified_by TEXT NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (state_id, polling_unit_id)
);
