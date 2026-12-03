CREATE TABLE IF NOT EXISTS observer_attendance (
    id BIGSERIAL PRIMARY KEY,

    assignment_id BIGINT NOT NULL
        REFERENCES observer_assignments(id) ON DELETE CASCADE,

    observer_user_id TEXT NOT NULL,

    attendance_status VARCHAR(20) NOT NULL DEFAULT 'present'
        CHECK (
            attendance_status IN (
                'present',
                'late',
                'absent',
                'checked_out'
            )
        ),

    check_in_at TIMESTAMPTZ,
    check_out_at TIMESTAMPTZ,

    check_in_latitude DECIMAL(10,7),
    check_in_longitude DECIMAL(10,7),

    check_out_latitude DECIMAL(10,7),
    check_out_longitude DECIMAL(10,7),

    check_in_note TEXT,
    check_out_note TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (assignment_id)
);

CREATE INDEX IF NOT EXISTS idx_observer_attendance_observer
ON observer_attendance(observer_user_id, check_in_at DESC);

CREATE INDEX IF NOT EXISTS idx_observer_attendance_status
ON observer_attendance(attendance_status, check_in_at DESC);

CREATE INDEX IF NOT EXISTS idx_observer_attendance_assignment
ON observer_attendance(assignment_id);

CREATE INDEX IF NOT EXISTS idx_observer_attendance_date
ON observer_attendance(check_in_at DESC);
