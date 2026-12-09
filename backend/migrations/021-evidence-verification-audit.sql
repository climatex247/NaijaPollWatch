-- Migration 021: Unified evidence verification audit trail
CREATE TABLE IF NOT EXISTS public.evidence_verification_audit (
  id BIGSERIAL PRIMARY KEY,
  source_type VARCHAR(20) NOT NULL CHECK (source_type IN ('incident','observation')),
  report_reference VARCHAR(60) NOT NULL,
  reviewer_user_id TEXT NOT NULL,
  action VARCHAR(30) NOT NULL,
  previous_status VARCHAR(30),
  new_status VARCHAR(30) NOT NULL,
  review_note VARCHAR(2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_evidence_verification_audit_report
  ON public.evidence_verification_audit(source_type, report_reference, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_evidence_verification_audit_created
  ON public.evidence_verification_audit(created_at DESC);
