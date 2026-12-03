-- Accelerate active observer deployment lookups by polling-unit location.
CREATE INDEX IF NOT EXISTS idx_observer_assignments_active_location
ON observer_assignments (
    state_code,
    lga_code,
    ward_code,
    polling_unit_code
)
WHERE status IN ('assigned', 'accepted', 'in_progress');

-- Accelerate individual observer workload and performance rankings.
CREATE INDEX IF NOT EXISTS idx_observer_assignments_observer_status
ON observer_assignments (
    observer_user_id,
    status
);

-- Accelerate completed-assignment time calculations.
CREATE INDEX IF NOT EXISTS idx_observer_assignments_completed_time
ON observer_assignments (
    observer_user_id,
    completed_at
)
WHERE status = 'completed'
  AND completed_at IS NOT NULL;

-- Accelerate known polling-unit coverage-gap intelligence.
CREATE INDEX IF NOT EXISTS idx_polling_observations_location_recent
ON polling_unit_observations (
    state_code,
    lga_code,
    ward_code,
    polling_unit_code,
    observed_at DESC
);

-- Support recent observation lookups for individual polling units.
CREATE INDEX IF NOT EXISTS idx_polling_observations_unit_recent
ON polling_unit_observations (
    polling_unit_code,
    observed_at DESC
);
