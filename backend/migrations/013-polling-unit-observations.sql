CREATE TABLE IF NOT EXISTS polling_unit_observations (
    id BIGSERIAL PRIMARY KEY,
    observation_reference VARCHAR(50) UNIQUE NOT NULL,
    observer_user_id TEXT NOT NULL,
    observation_type VARCHAR(60) NOT NULL CHECK (
        observation_type IN (
            'voter_turnout',
            'accreditation',
            'election_materials',
            'election_officials',
            'queue_and_delays',
            'accessibility',
            'security_presence',
            'voting_conduct',
            'result_display',
            'other'
        )
    ),
    title VARCHAR(200) NOT NULL,
    description TEXT NOT NULL,
    state_code VARCHAR(50),
    lga_code VARCHAR(50),
    ward_code VARCHAR(50),
    polling_unit_code VARCHAR(100) NOT NULL,
    observed_at TIMESTAMPTZ NOT NULL,
    latitude DECIMAL(10,7),
    longitude DECIMAL(10,7),
    voter_count INTEGER,
    accredited_voter_count INTEGER,
    severity VARCHAR(20) NOT NULL DEFAULT 'low'
        CHECK (severity IN ('low','medium','high','critical')),
    evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
    status VARCHAR(30) NOT NULL DEFAULT 'submitted'
        CHECK (status IN ('submitted','under_review','verified','rejected')),
    reviewed_by TEXT,
    reviewed_at TIMESTAMPTZ,
    review_notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pu_observations_reference
ON polling_unit_observations(observation_reference);

CREATE INDEX IF NOT EXISTS idx_pu_observations_observer
ON polling_unit_observations(observer_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pu_observations_location
ON polling_unit_observations(state_code, lga_code, ward_code, polling_unit_code);

CREATE INDEX IF NOT EXISTS idx_pu_observations_status
ON polling_unit_observations(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pu_observations_type
ON polling_unit_observations(observation_type);

CREATE INDEX IF NOT EXISTS idx_pu_observations_date
ON polling_unit_observations(observed_at DESC);
