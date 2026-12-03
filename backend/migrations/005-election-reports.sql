CREATE TABLE IF NOT EXISTS election_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    report_reference VARCHAR(30) UNIQUE NOT NULL,
    user_id TEXT NOT NULL,
    election_type VARCHAR(50) NOT NULL,
    election_date DATE,
    state VARCHAR(100) NOT NULL,
    lga VARCHAR(100) NOT NULL,
    ward VARCHAR(100),
    polling_unit VARCHAR(150),
    incident_category VARCHAR(60) NOT NULL,
    incident_description TEXT NOT NULL,
    incident_time TIMESTAMPTZ,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    evidence JSONB NOT NULL DEFAULT '[]',
    status VARCHAR(20) NOT NULL DEFAULT 'submitted'
      CHECK (status IN (
        'submitted', 'under_review', 'verified',
        'rejected', 'resolved'
      )),
    admin_notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
    CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180)
);

CREATE INDEX IF NOT EXISTS election_reports_user_idx
ON election_reports(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS election_reports_status_idx
ON election_reports(status, created_at DESC);

CREATE INDEX IF NOT EXISTS election_reports_location_idx
ON election_reports(state, lga, ward);
