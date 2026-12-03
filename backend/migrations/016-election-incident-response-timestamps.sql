-- NAIJA POLL WATCH
-- Migration 016: Incident Response Time Tracking

ALTER TABLE election_incidents
    ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS first_response_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;

-- Automatically maintain response timestamps.
CREATE OR REPLACE FUNCTION npw_track_incident_response_times()
RETURNS TRIGGER AS $$
BEGIN
    -- Record officer assignment and reassignment.
    IF NEW.assigned_officer IS DISTINCT FROM OLD.assigned_officer THEN
        IF NEW.assigned_officer IS NOT NULL
           AND BTRIM(NEW.assigned_officer) <> '' THEN
            NEW.assigned_at := NOW();
        ELSE
            NEW.assigned_at := NULL;
        END IF;
    END IF;

    -- Record the first status transition out of submitted.
    IF NEW.status IS DISTINCT FROM OLD.status
       AND OLD.status = 'submitted'
       AND NEW.first_response_at IS NULL THEN
        NEW.first_response_at := NOW();
    END IF;

    -- Record resolution and clear the current resolution
    -- timestamp if an incident is reopened.
    IF NEW.status = 'resolved'
       AND OLD.status IS DISTINCT FROM 'resolved' THEN
        NEW.resolved_at := NOW();

    ELSIF NEW.status <> 'resolved'
       AND OLD.status = 'resolved' THEN
        NEW.resolved_at := NULL;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_npw_incident_response_times
ON election_incidents;

CREATE TRIGGER trg_npw_incident_response_times
BEFORE UPDATE OF assigned_officer, status
ON election_incidents
FOR EACH ROW
EXECUTE FUNCTION npw_track_incident_response_times();

-- Indexes for response-time reporting.
CREATE INDEX IF NOT EXISTS idx_incidents_assigned_at
ON election_incidents(assigned_at)
WHERE assigned_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_incidents_first_response_at
ON election_incidents(first_response_at)
WHERE first_response_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_incidents_resolved_at
ON election_incidents(resolved_at)
WHERE resolved_at IS NOT NULL;
