CREATE TABLE IF NOT EXISTS observer_assignments (
    id BIGSERIAL PRIMARY KEY,
    assignment_reference VARCHAR(60) UNIQUE NOT NULL,
    observer_user_id TEXT NOT NULL,
    assigned_by TEXT NOT NULL,

    state_code VARCHAR(30) NOT NULL,
    lga_code VARCHAR(50) NOT NULL,
    ward_code VARCHAR(60),
    polling_unit_code VARCHAR(100),

    assignment_title VARCHAR(200) NOT NULL,
    instructions TEXT,
    election_name VARCHAR(200),

    scheduled_start TIMESTAMPTZ,
    scheduled_end TIMESTAMPTZ,

    status VARCHAR(30) NOT NULL DEFAULT 'assigned'
        CHECK (status IN (
            'assigned',
            'accepted',
            'declined',
            'in_progress',
            'completed',
            'cancelled'
        )),

    response_note TEXT,
    admin_note TEXT,
    accepted_at TIMESTAMPTZ,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_observer_assignments_observer
ON observer_assignments(observer_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_observer_assignments_status
ON observer_assignments(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_observer_assignments_location
ON observer_assignments(state_code, lga_code, ward_code, polling_unit_code);

CREATE INDEX IF NOT EXISTS idx_observer_assignments_schedule
ON observer_assignments(scheduled_start, scheduled_end);
