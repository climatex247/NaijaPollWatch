-- Migration 018: Observation review audit history

CREATE TABLE IF NOT EXISTS observation_review_audit (
    id BIGSERIAL PRIMARY KEY,
    report_id TEXT NOT NULL,
    observation_reference TEXT,
    action TEXT NOT NULL,
    previous_status TEXT,
    new_status TEXT,
    previous_reviewed_by TEXT,
    new_reviewed_by TEXT,
    previous_review_notes TEXT,
    new_review_notes TEXT,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_observation_review_audit_report
    ON observation_review_audit(report_id, changed_at DESC);

CREATE INDEX IF NOT EXISTS idx_observation_review_audit_changed_at
    ON observation_review_audit(changed_at DESC);

CREATE OR REPLACE FUNCTION record_observation_review_history()
RETURNS TRIGGER AS $$
BEGIN
    IF OLD.status IS DISTINCT FROM NEW.status
       OR OLD.reviewed_by IS DISTINCT FROM NEW.reviewed_by
       OR OLD.review_notes IS DISTINCT FROM NEW.review_notes
       OR OLD.reviewed_at IS DISTINCT FROM NEW.reviewed_at
    THEN
        INSERT INTO observation_review_audit (
            report_id,
            observation_reference,
            action,
            previous_status,
            new_status,
            previous_reviewed_by,
            new_reviewed_by,
            previous_review_notes,
            new_review_notes
        )
        VALUES (
            NEW.id::TEXT,
            NEW.observation_reference,
            'review_updated',
            OLD.status,
            NEW.status,
            OLD.reviewed_by::TEXT,
            NEW.reviewed_by::TEXT,
            OLD.review_notes,
            NEW.review_notes
        );
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_observation_review_history
    ON polling_unit_observations;

CREATE TRIGGER trg_observation_review_history
AFTER UPDATE ON polling_unit_observations
FOR EACH ROW
EXECUTE FUNCTION record_observation_review_history();
