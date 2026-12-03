
-- NAIJA POLL WATCH
-- Migration 012: Election Incident Management

CREATE TABLE IF NOT EXISTS election_incidents (
    id BIGSERIAL PRIMARY KEY,

    incident_reference VARCHAR(40) NOT NULL UNIQUE,

    reporter_user_id TEXT NOT NULL,

    incident_type VARCHAR(60) NOT NULL CHECK (
        incident_type IN (
            'violence',
            'voter_intimidation',
            'ballot_snatching',
            'vote_buying',
            'electoral_malpractice',
            'missing_election_materials',
            'polling_unit_disruption',
            'result_manipulation',
            'overvoting',
            'underage_voting',
            'other'
        )
    ),

    title VARCHAR(200) NOT NULL,
    description TEXT NOT NULL,

    state_code VARCHAR(20),
    lga_code VARCHAR(30),
    ward_code VARCHAR(40),
    polling_unit_code VARCHAR(60),

    latitude DECIMAL(10,7),
    longitude DECIMAL(10,7),

    occurred_at TIMESTAMPTZ NOT NULL,

    evidence JSONB NOT NULL DEFAULT '[]'::jsonb,

    severity VARCHAR(20) NOT NULL DEFAULT 'medium'
        CHECK (severity IN ('low', 'medium', 'high', 'critical')),

    status VARCHAR(30) NOT NULL DEFAULT 'submitted'
        CHECK (status IN (
            'submitted',
            'under_review',
            'verified',
            'rejected',
            'resolved'
        )),

    assigned_officer TEXT,
    verified_by TEXT,
    verified_at TIMESTAMPTZ,

    resolution_notes TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_incidents_reporter
ON election_incidents(reporter_user_id);

CREATE INDEX IF NOT EXISTS idx_incidents_status
ON election_incidents(status);

CREATE INDEX IF NOT EXISTS idx_incidents_type
ON election_incidents(incident_type);

CREATE INDEX IF NOT EXISTS idx_incidents_location
ON election_incidents(state_code, lga_code, ward_code);

CREATE INDEX IF NOT EXISTS idx_incidents_polling_unit
ON election_incidents(polling_unit_code);

CREATE INDEX IF NOT EXISTS idx_incidents_created
ON election_incidents(created_at DESC);

CREATE TABLE IF NOT EXISTS election_incident_updates (
    id BIGSERIAL PRIMARY KEY,

    incident_id BIGINT NOT NULL
        REFERENCES election_incidents(id) ON DELETE CASCADE,

    updated_by TEXT NOT NULL,

    previous_status VARCHAR(30),
    new_status VARCHAR(30),

    update_message TEXT NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_incident_updates_incident
ON election_incident_updates(incident_id, created_at DESC);

