-- Migration 019: Prevent duplicate offline report submissions.

ALTER TABLE election_incidents
ADD COLUMN IF NOT EXISTS client_report_id UUID;

CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_reporter_client_id
ON election_incidents (reporter_user_id, client_report_id)
WHERE client_report_id IS NOT NULL;

ALTER TABLE polling_unit_observations
ADD COLUMN IF NOT EXISTS client_report_id UUID;

CREATE UNIQUE INDEX IF NOT EXISTS idx_observations_observer_client_id
ON polling_unit_observations (observer_user_id, client_report_id)
WHERE client_report_id IS NOT NULL;
