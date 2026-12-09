const express = require('express');

function registerObserverDeploymentIntelligenceRoutes(app, {
    pool,
    authenticate,
    requireAdmin,
    getUserId
}) {
    const router = express.Router();

    const ACTIVE_STATUSES = ['assigned', 'accepted', 'in_progress'];

    router.get('/admin/deployment-intelligence', authenticate, async (req, res, next) => {
        try {
            const result = await pool.query(
                'SELECT role FROM public.admin_roles WHERE user_id = $1 LIMIT 1',
                [String(getUserId(req))]
            );
            if (!result.rowCount || result.rows[0].role !== 'super_admin') {
                return res.status(403).json({
                    success: false,
                    message: 'Founder access required for national deployment intelligence.'
                });
            }
            next();
        } catch (error) {
            console.error('Deployment intelligence founder authorization:', error.message);
            return res.status(500).json({
                success: false,
                message: 'Unable to verify founder access.'
            });
        }
    }, async (req, res) => {
        try {
            const summaryQuery = await pool.query(`
                SELECT
                    COUNT(a.id)::int AS total_assignments,

                    COUNT(a.id) FILTER (
                        WHERE a.status IN ('assigned', 'accepted', 'in_progress')
                    )::int AS active_assignments,

                    COUNT(a.id) FILTER (
                        WHERE a.status = 'completed'
                    )::int AS completed_assignments,

                    COUNT(a.id) FILTER (
                        WHERE a.status = 'declined'
                    )::int AS declined_assignments,

                    COUNT(a.id) FILTER (
                        WHERE a.status = 'cancelled'
                    )::int AS cancelled_assignments,

                    COUNT(DISTINCT a.observer_user_id)::int AS unique_observers,

                    COUNT(DISTINCT (
                        a.state_code,
                        a.lga_code,
                        a.ward_code,
                        a.polling_unit_code
                    )) FILTER (
                        WHERE a.polling_unit_code IS NOT NULL
                          AND a.polling_unit_code <> ''
                    )::int AS assigned_polling_units,

                    COUNT(att.id)::int AS attendance_recorded,

                    COUNT(att.id) FILTER (
                        WHERE att.attendance_status IN ('present', 'late', 'checked_out')
                    )::int AS attended,

                    COUNT(att.id) FILTER (
                        WHERE att.attendance_status = 'absent'
                    )::int AS absent,

                    COUNT(a.id) FILTER (
                        WHERE a.status IN ('assigned', 'accepted', 'in_progress', 'completed')
                          AND att.id IS NULL
                    )::int AS attendance_missing

                FROM observer_assignments a
                LEFT JOIN observer_attendance att
                    ON att.assignment_id = a.id
            `);

            const locationQuery = await pool.query(`
                SELECT
                    a.state_code,
                    a.lga_code,
                    COALESCE(a.ward_code, 'Unspecified') AS ward_code,

                    COUNT(*)::int AS total_assignments,

                    COUNT(*) FILTER (
                        WHERE a.status IN ('assigned', 'accepted', 'in_progress')
                    )::int AS active_assignments,

                    COUNT(*) FILTER (
                        WHERE a.status = 'completed'
                    )::int AS completed_assignments,

                    COUNT(DISTINCT a.observer_user_id)::int AS unique_observers,

                    COUNT(DISTINCT a.polling_unit_code) FILTER (
                        WHERE a.polling_unit_code IS NOT NULL
                          AND a.polling_unit_code <> ''
                    )::int AS assigned_polling_units,

                    COUNT(att.id)::int AS attendance_recorded,

                    COUNT(att.id) FILTER (
                        WHERE att.attendance_status IN ('present', 'late', 'checked_out')
                    )::int AS attended,

                    COUNT(att.id) FILTER (
                        WHERE att.attendance_status = 'absent'
                    )::int AS absent

                FROM observer_assignments a
                LEFT JOIN observer_attendance att
                    ON att.assignment_id = a.id
                GROUP BY GROUPING SETS (
                    (a.state_code),
                    (a.state_code, a.lga_code),
                    (a.state_code, a.lga_code, a.ward_code)
                )
                ORDER BY
                    GROUPING(a.state_code),
                    GROUPING(a.lga_code),
                    GROUPING(a.ward_code),
                    total_assignments DESC
            `);

            const gapsQuery = await pool.query(`
                SELECT
                    o.state_code,
                    o.lga_code,
                    o.ward_code,
                    o.polling_unit_code,
                    COUNT(*) OVER()::int AS total_gap_locations,
                    COUNT(*)::int AS observation_count,
                    MAX(o.observed_at) AS last_observed_at,
                    (ARRAY_AGG(
                        o.severity
                        ORDER BY CASE o.severity
                            WHEN 'critical' THEN 4
                            WHEN 'high' THEN 3
                            WHEN 'medium' THEN 2
                            WHEN 'low' THEN 1
                            ELSE 0
                        END DESC
                    ))[1] AS highest_reported_severity

                FROM polling_unit_observations o

                WHERE o.polling_unit_code IS NOT NULL
                  AND o.polling_unit_code <> ''

                  AND NOT EXISTS (
                      SELECT 1
                      FROM observer_assignments a
                      WHERE a.state_code = o.state_code
                        AND a.lga_code = o.lga_code
                        AND COALESCE(a.ward_code, '') = COALESCE(o.ward_code, '')
                        AND a.polling_unit_code = o.polling_unit_code
                        AND a.status IN ('assigned', 'accepted', 'in_progress')
                  )

                GROUP BY
                    o.state_code,
                    o.lga_code,
                    o.ward_code,
                    o.polling_unit_code

                ORDER BY MAX(o.observed_at) DESC
                LIMIT 1000
            `);


            const observerPerformanceQuery = await pool.query(`
                SELECT
                    a.observer_user_id,
                    COUNT(*)::int AS total_assignments,

                    COUNT(*) FILTER (
                        WHERE a.status IN ('assigned', 'accepted', 'in_progress')
                    )::int AS active_assignments,

                    COUNT(*) FILTER (
                        WHERE a.status = 'completed'
                    )::int AS completed_assignments,

                    COUNT(*) FILTER (
                        WHERE a.status = 'declined'
                    )::int AS declined_assignments,

                    COUNT(att.id)::int AS attendance_recorded,

                    COUNT(att.id) FILTER (
                        WHERE att.attendance_status IN ('present', 'late', 'checked_out')
                    )::int AS attended,

                    COUNT(att.id) FILTER (
                        WHERE att.attendance_status = 'absent'
                    )::int AS absent,

                    ROUND(
                        (
                            COUNT(*) FILTER (WHERE a.status = 'completed')::numeric
                            / NULLIF(COUNT(*), 0)
                        ) * 100,
                        2
                    ) AS completion_rate,

                    ROUND(
                        (
                            AVG(
                                EXTRACT(EPOCH FROM (a.completed_at - a.created_at)) / 3600
                            ) FILTER (WHERE a.completed_at IS NOT NULL)
                        )::numeric,
                        2
                    ) AS average_completion_hours

                FROM observer_assignments a
                LEFT JOIN observer_attendance att
                    ON att.assignment_id = a.id

                GROUP BY a.observer_user_id

                ORDER BY
                    COUNT(*) FILTER (WHERE a.status = 'completed') DESC,
                    COUNT(*) DESC

                LIMIT 1000
            `);


            // Observer workload balancing and operational alerts.
            const workloadAlertsQuery = await pool.query(`
                SELECT
                    a.observer_user_id,
                    COUNT(*)::int AS total_assignments,
                    COUNT(*) FILTER (
                        WHERE a.status IN ('assigned', 'accepted', 'in_progress')
                    )::int AS active_assignments,
                    COUNT(*) FILTER (
                        WHERE a.status = 'completed'
                    )::int AS completed_assignments
                FROM observer_assignments a
                GROUP BY a.observer_user_id
                HAVING COUNT(*) FILTER (
                    WHERE a.status IN ('assigned', 'accepted', 'in_progress')
                ) >= 5
                ORDER BY active_assignments DESC
                LIMIT 1000
            `);

            const unacceptedAssignmentsQuery = await pool.query(`
                SELECT
                    id,
                    assignment_reference,
                    observer_user_id,
                    state_code,
                    lga_code,
                    ward_code,
                    polling_unit_code,
                    assignment_title,
                    scheduled_start,
                    created_at,
                    EXTRACT(EPOCH FROM (NOW() - created_at)) / 3600
                        AS waiting_hours
                FROM observer_assignments
                WHERE status = 'assigned'
                  AND created_at <= NOW() - INTERVAL '24 hours'
                ORDER BY created_at ASC
                LIMIT 1000
            `);

            const overdueAssignmentsQuery = await pool.query(`
                SELECT
                    id,
                    assignment_reference,
                    observer_user_id,
                    state_code,
                    lga_code,
                    ward_code,
                    polling_unit_code,
                    assignment_title,
                    status,
                    scheduled_end,
                    EXTRACT(EPOCH FROM (NOW() - scheduled_end)) / 3600
                        AS overdue_hours
                FROM observer_assignments
                WHERE status IN ('assigned', 'accepted', 'in_progress')
                  AND scheduled_end IS NOT NULL
                  AND scheduled_end < NOW()
                ORDER BY scheduled_end ASC
                LIMIT 1000
            `);

            const missingAttendanceQuery = await pool.query(`
                SELECT
                    a.id,
                    a.assignment_reference,
                    a.observer_user_id,
                    a.state_code,
                    a.lga_code,
                    a.ward_code,
                    a.polling_unit_code,
                    a.assignment_title,
                    a.status,
                    a.scheduled_start
                FROM observer_assignments a
                WHERE a.status IN ('accepted', 'in_progress')
                  AND a.scheduled_start IS NOT NULL
                  AND a.scheduled_start <= NOW()
                  AND NOT EXISTS (
                      SELECT 1
                      FROM observer_attendance att
                      WHERE att.assignment_id = a.id
                  )
                ORDER BY a.scheduled_start ASC
                LIMIT 1000
            `);


            // National observer deployment readiness and efficiency.
            const deploymentReadinessQuery = await pool.query(`
                SELECT
                    COUNT(*)::int AS total_assignments,

                    COUNT(*) FILTER (
                        WHERE status IN ('accepted', 'in_progress', 'completed')
                    )::int AS accepted_assignments,

                    COUNT(*) FILTER (
                        WHERE status = 'declined'
                    )::int AS declined_assignments,

                    COUNT(*) FILTER (
                        WHERE status = 'completed'
                    )::int AS completed_assignments,

                    COUNT(*) FILTER (
                        WHERE status IN ('assigned', 'accepted', 'in_progress')
                    )::int AS active_assignments,

                    ROUND(
                        COUNT(*) FILTER (
                            WHERE status IN ('accepted', 'in_progress', 'completed')
                        )::numeric * 100 /
                        NULLIF(COUNT(*), 0),
                        2
                    ) AS acceptance_rate,

                    ROUND(
                        COUNT(*) FILTER (
                            WHERE status = 'completed'
                        )::numeric * 100 /
                        NULLIF(COUNT(*), 0),
                        2
                    ) AS completion_rate,

                    ROUND(
                        COUNT(*) FILTER (
                            WHERE status = 'declined'
                        )::numeric * 100 /
                        NULLIF(COUNT(*), 0),
                        2
                    ) AS decline_rate,

                    ROUND(
                        AVG(
                            EXTRACT(EPOCH FROM (completed_at - created_at)) / 3600
                        ) FILTER (
                            WHERE status = 'completed'
                              AND completed_at IS NOT NULL
                        )::numeric,
                        2
                    ) AS average_completion_hours
                FROM observer_assignments
            `);

            const deploymentGeographyQuery = await pool.query(`
                SELECT
                    state_code,
                    lga_code,
                    COUNT(*)::int AS total_assignments,
                    COUNT(*) FILTER (
                        WHERE status IN ('assigned', 'accepted', 'in_progress')
                    )::int AS active_assignments,
                    COUNT(*) FILTER (
                        WHERE status = 'completed'
                    )::int AS completed_assignments,
                    COUNT(*) FILTER (
                        WHERE status = 'declined'
                    )::int AS declined_assignments,
                    COUNT(DISTINCT observer_user_id)::int AS unique_observers,
                    ROUND(
                        COUNT(*) FILTER (
                            WHERE status = 'completed'
                        )::numeric * 100 /
                        NULLIF(COUNT(*), 0),
                        2
                    ) AS completion_rate
                FROM observer_assignments
                GROUP BY state_code, lga_code
                ORDER BY total_assignments DESC
                LIMIT 1000
            `);

            const readiness = deploymentReadinessQuery.rows[0] || {};
            const readinessTotal = Number(readiness.total_assignments || 0);
            const readinessAttendance = Number(summaryQuery.rows[0]?.attendance_recorded || 0);
            const readinessAttended = Number(summaryQuery.rows[0]?.attended || 0);

            const summary = summaryQuery.rows[0] || {};
            const recorded = Number(summary.attendance_recorded || 0);
            const attended = Number(summary.attended || 0);

            const locations = locationQuery.rows.map(row => {
                const result = { ...row };

                for (const key of [
                    'total_assignments',
                    'active_assignments',
                    'completed_assignments',
                    'unique_observers',
                    'assigned_polling_units',
                    'attendance_recorded',
                    'attended',
                    'absent'
                ]) {
                    result[key] = Number(result[key] || 0);
                }

                result.attendance_rate = result.attendance_recorded
                    ? Number((result.attended / result.attendance_recorded * 100).toFixed(2))
                    : 0;

                result.level = result.ward_code !== 'Unspecified'
                    ? 'ward'
                    : result.lga_code
                        ? 'lga'
                        : 'state';

                return result;
            });

            const states = locations.filter(row => row.level === 'state');
            const lgas = locations.filter(row => row.level === 'lga');
            const wards = locations.filter(row => row.level === 'ward');

            const numericSummary = {};
            for (const [key, value] of Object.entries(summary)) {
                numericSummary[key] = Number(value || 0);
            }

            numericSummary.attendance_rate = recorded
                ? Number((attended / recorded * 100).toFixed(2))
                : 0;

            numericSummary.active_deployment_gaps = gapsQuery.rows.length
                ? Number(gapsQuery.rows[0].total_gap_locations || 0)
                : 0;

            numericSummary.returned_gap_locations = gapsQuery.rows.length;

            res.json({
                success: true,
                generatedAt: new Date().toISOString(),
                summary: numericSummary,
                rankings: {
                    states,
                    lgas,
                    wards,
                    observers: observerPerformanceQuery.rows.map(row => ({
                        ...row,
                        total_assignments: Number(row.total_assignments || 0),
                        active_assignments: Number(row.active_assignments || 0),
                        completed_assignments: Number(row.completed_assignments || 0),
                        declined_assignments: Number(row.declined_assignments || 0),
                        attendance_recorded: Number(row.attendance_recorded || 0),
                        attended: Number(row.attended || 0),
                        absent: Number(row.absent || 0),
                        completion_rate: Number(row.completion_rate || 0),
                        average_completion_hours:
                            row.average_completion_hours === null
                                ? null
                                : Number(row.average_completion_hours)
                    }))
                },
                workloadIntelligence: {
                    overloadedObservers: workloadAlertsQuery.rows.map(row => ({
                        ...row,
                        total_assignments: Number(row.total_assignments || 0),
                        active_assignments: Number(row.active_assignments || 0),
                        completed_assignments: Number(row.completed_assignments || 0),
                        workload_limit: 5
                    })),
                    unacceptedAssignments: unacceptedAssignmentsQuery.rows.map(row => ({
                        ...row,
                        waiting_hours: Number(Number(row.waiting_hours || 0).toFixed(2))
                    })),
                    overdueAssignments: overdueAssignmentsQuery.rows.map(row => ({
                        ...row,
                        overdue_hours: Number(Number(row.overdue_hours || 0).toFixed(2))
                    })),
                    missingAttendanceAssignments: missingAttendanceQuery.rows
                },
                workloadAlertCounts: {
                    overloaded_observers: workloadAlertsQuery.rows.length,
                    unaccepted_assignments: unacceptedAssignmentsQuery.rows.length,
                    overdue_assignments: overdueAssignmentsQuery.rows.length,
                    missing_attendance_assignments: missingAttendanceQuery.rows.length
                },
                deploymentRecommendations: gapsQuery.rows
                    .map(row => {
                        const severity = String(
                            row.highest_reported_severity || 'low'
                        ).toLowerCase();

                        const priority = {
                            critical: 4,
                            high: 3,
                            medium: 2,
                            low: 1
                        }[severity] || 0;

                        return {
                            state_code: row.state_code,
                            lga_code: row.lga_code,
                            ward_code: row.ward_code,
                            polling_unit_code: row.polling_unit_code,
                            observation_count: Number(row.observation_count || 0),
                            highest_reported_severity: severity,
                            last_observed_at: row.last_observed_at,
                            priority_score: priority,
                            recommendation: priority >= 4
                                ? 'URGENT: Review this location for immediate observer deployment.'
                                : priority >= 3
                                    ? 'HIGH PRIORITY: Review and consider additional observer deployment.'
                                    : priority >= 2
                                        ? 'REVIEW: Consider observer coverage for this location.'
                                        : 'MONITOR: Review recorded activity and deployment needs.'
                        };
                    })
                    .sort((a, b) =>
                        b.priority_score - a.priority_score ||
                        b.observation_count - a.observation_count ||
                        new Date(b.last_observed_at || 0) -
                            new Date(a.last_observed_at || 0)
                    )
                    .slice(0, 1000),
                deploymentReadiness: {
                    total_assignments: Number(readiness.total_assignments || 0),
                    accepted_assignments: Number(readiness.accepted_assignments || 0),
                    declined_assignments: Number(readiness.declined_assignments || 0),
                    completed_assignments: Number(readiness.completed_assignments || 0),
                    active_assignments: Number(readiness.active_assignments || 0),
                    acceptance_rate: Number(readiness.acceptance_rate || 0),
                    completion_rate: Number(readiness.completion_rate || 0),
                    decline_rate: Number(readiness.decline_rate || 0),
                    attendance_rate: readinessAttendance
                        ? Number((readinessAttended / readinessAttendance * 100).toFixed(2))
                        : 0,
                    average_completion_hours:
                        readiness.average_completion_hours === null
                            ? null
                            : Number(readiness.average_completion_hours)
                },
                deploymentGeography: deploymentGeographyQuery.rows.map(row => ({
                    ...row,
                    total_assignments: Number(row.total_assignments || 0),
                    active_assignments: Number(row.active_assignments || 0),
                    completed_assignments: Number(row.completed_assignments || 0),
                    declined_assignments: Number(row.declined_assignments || 0),
                    unique_observers: Number(row.unique_observers || 0),
                    completion_rate: Number(row.completion_rate || 0)
                })),
                knownLocationsWithoutActiveAssignment: gapsQuery.rows,
                coverageNotice:
                    'Coverage figures are based on observer assignments and polling-unit locations recorded in this system. They are not a verified count of all polling units in Nigeria.'
            });

        } catch (error) {
            console.error('Observer deployment intelligence error:', error);

            res.status(500).json({
                success: false,
                message: 'Could not load observer deployment intelligence.'
            });
        }
    });



    // ATTENDANCE QUALITY INTELLIGENCE
    router.get('/admin/deployment-intelligence/attendance-quality', authenticate, requireAdmin,  authenticate, requireAdmin, async (req, res) => {
        try {
            const [national, states] = await Promise.all([
                pool.query(`
                    SELECT
                        COUNT(*)::bigint AS total_records,
                        COUNT(*) FILTER (
                            WHERE attendance_status = 'present'
                        )::bigint AS present,
                        COUNT(*) FILTER (
                            WHERE attendance_status = 'late'
                        )::bigint AS late,
                        COUNT(*) FILTER (
                            WHERE attendance_status = 'absent'
                        )::bigint AS absent,
                        COUNT(*) FILTER (
                            WHERE attendance_status = 'checked_out'
                        )::bigint AS checked_out,
                        COUNT(*) FILTER (
                            WHERE check_in_at IS NOT NULL
                              AND check_out_at IS NULL
                        )::bigint AS currently_checked_in,
                        COUNT(*) FILTER (
                            WHERE check_in_at IS NOT NULL
                        )::bigint AS total_check_ins,
                        COUNT(*) FILTER (
                            WHERE check_out_at IS NOT NULL
                        )::bigint AS total_check_outs
                    FROM observer_attendance
                `),

                pool.query(`
                    SELECT
                        o.state_code,
                        COUNT(att.id)::bigint AS attendance_records,
                        COUNT(att.id) FILTER (
                            WHERE att.attendance_status = 'present'
                        )::bigint AS present,
                        COUNT(att.id) FILTER (
                            WHERE att.attendance_status = 'late'
                        )::bigint AS late,
                        COUNT(att.id) FILTER (
                            WHERE att.attendance_status = 'absent'
                        )::bigint AS absent,
                        COUNT(att.id) FILTER (
                            WHERE att.attendance_status = 'checked_out'
                        )::bigint AS checked_out,
                        COUNT(att.id) FILTER (
                            WHERE att.check_in_at IS NOT NULL
                              AND att.check_out_at IS NULL
                        )::bigint AS currently_checked_in
                    FROM observer_assignments o
                    LEFT JOIN observer_attendance att
                        ON att.assignment_id = o.id
                    GROUP BY o.state_code
                    ORDER BY attendance_records DESC, o.state_code ASC
                `)
            ]);

            const convert = row => Object.fromEntries(
                Object.entries(row).map(([key, value]) => [
                    key,
                    value === null ? null :
                    key === 'state_code' ? value : Number(value)
                ])
            );

            const summary = convert(national.rows[0]);
            const recorded = summary.total_records || 0;
            const attended =
                summary.present +
                summary.late +
                summary.checked_out;

            summary.attendance_rate = recorded
                ? Number((attended / recorded * 100).toFixed(2))
                : 0;

            summary.checkout_rate = summary.total_check_ins
                ? Number((
                    summary.total_check_outs /
                    summary.total_check_ins * 100
                ).toFixed(2))
                : 0;

            res.json({
                success: true,
                generatedAt: new Date().toISOString(),
                summary,
                states: states.rows.map(convert),
                dataNotice:
                    'Attendance statistics represent recorded attendance entries, not independently verified physical presence.'
            });

        } catch (error) {
            console.error('Attendance quality intelligence:', error);

            res.status(500).json({
                success: false,
                message: 'Unable to generate attendance quality intelligence.'
            });
        }
    });


    // NATIONAL DEPLOYMENT TRENDS
    router.get('/admin/deployment-intelligence/trends', authenticate, requireAdmin,  authenticate, requireAdmin, async (req, res) => {
        try {
            const days = Math.min(
                Math.max(parseInt(req.query.days, 10) || 30, 1),
                365
            );

            const result = await pool.query(`
                WITH dates AS (
                    SELECT generate_series(
                        CURRENT_DATE - ($1::int - 1),
                        CURRENT_DATE,
                        INTERVAL '1 day'
                    )::date AS report_date
                ),

                assignments AS (
                    SELECT
                        DATE(created_at) AS report_date,
                        COUNT(*)::bigint AS created,
                        COUNT(*) FILTER (
                            WHERE status IN (
                                'accepted',
                                'in_progress',
                                'completed'
                            )
                        )::bigint AS accepted,
                        COUNT(*) FILTER (
                            WHERE status = 'completed'
                        )::bigint AS completed
                    FROM observer_assignments
                    WHERE created_at >=
                        CURRENT_DATE - ($1::int - 1)
                    GROUP BY DATE(created_at)
                ),

                attendance AS (
                    SELECT
                        DATE(check_in_at) AS report_date,
                        COUNT(*)::bigint AS check_ins
                    FROM observer_attendance
                    WHERE check_in_at >=
                        CURRENT_DATE - ($1::int - 1)
                    GROUP BY DATE(check_in_at)
                ),

                departures AS (
                    SELECT
                        DATE(check_out_at) AS report_date,
                        COUNT(*)::bigint AS check_outs
                    FROM observer_attendance
                    WHERE check_out_at >=
                        CURRENT_DATE - ($1::int - 1)
                    GROUP BY DATE(check_out_at)
                )

                SELECT
                    d.report_date,
                    COALESCE(a.created, 0)::bigint AS assignments_created,
                    COALESCE(a.accepted, 0)::bigint AS assignments_accepted,
                    COALESCE(a.completed, 0)::bigint AS assignments_completed,
                    COALESCE(att.check_ins, 0)::bigint AS observer_check_ins,
                    COALESCE(dep.check_outs, 0)::bigint AS observer_check_outs

                FROM dates d

                LEFT JOIN assignments a
                    ON a.report_date = d.report_date

                LEFT JOIN attendance att
                    ON att.report_date = d.report_date

                LEFT JOIN departures dep
                    ON dep.report_date = d.report_date

                ORDER BY d.report_date ASC
            `, [days]);

            const trends = result.rows.map(row => ({
                ...row,
                assignments_created: Number(row.assignments_created),
                assignments_accepted: Number(row.assignments_accepted),
                assignments_completed: Number(row.assignments_completed),
                observer_check_ins: Number(row.observer_check_ins),
                observer_check_outs: Number(row.observer_check_outs)
            }));

            const totals = trends.reduce((acc, row) => {
                for (const key of [
                    'assignments_created',
                    'assignments_accepted',
                    'assignments_completed',
                    'observer_check_ins',
                    'observer_check_outs'
                ]) {
                    acc[key] += row[key];
                }

                return acc;
            }, {
                assignments_created: 0,
                assignments_accepted: 0,
                assignments_completed: 0,
                observer_check_ins: 0,
                observer_check_outs: 0
            });

            res.json({
                success: true,
                generatedAt: new Date().toISOString(),
                period: {
                    days,
                    startDate: trends[0]?.report_date || null,
                    endDate: trends[trends.length - 1]?.report_date || null
                },
                totals,
                count: trends.length,
                trends
            });

        } catch (error) {
            console.error('National deployment trends:', error);

            res.status(500).json({
                success: false,
                message: 'Unable to generate national deployment trends.'
            });
        }
    });



    // OBSERVER ATTENDANCE EXCEPTIONS MONITOR
    router.get('/admin/deployment-intelligence/attendance-exceptions',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const limit = Math.min(
                    Math.max(parseInt(req.query.limit, 10) || 100, 1),
                    1000
                );
                const offset = Math.max(
                    parseInt(req.query.offset, 10) || 0,
                    0
                );

                const stateCode = String(req.query.stateCode || '').trim();
                const lgaCode = String(req.query.lgaCode || '').trim();

                const result = await pool.query(`
                    SELECT
                        a.id AS assignment_id,
                        a.assignment_reference,
                        a.observer_user_id,
                        a.title,
                        a.election_name,
                        a.state_code,
                        a.lga_code,
                        a.ward_code,
                        a.polling_unit_code,
                        a.scheduled_start,
                        a.scheduled_end,
                        a.status AS assignment_status,
                        att.id AS attendance_id,
                        att.attendance_status,
                        att.check_in_at,
                        att.check_out_at,
                        CASE
                            WHEN att.id IS NULL
                                THEN 'missing_attendance'
                            WHEN att.attendance_status = 'absent'
                                THEN 'absent'
                            WHEN att.attendance_status = 'late'
                                THEN 'late'
                            WHEN att.attendance_status = 'present'
                                 AND att.check_in_at IS NULL
                                THEN 'checkin_not_recorded'
                            ELSE 'review'
                        END AS exception_type
                    FROM observer_assignments a
                    LEFT JOIN observer_attendance att
                        ON att.assignment_id = a.id
                    WHERE a.status NOT IN ('cancelled', 'declined')
                      AND a.scheduled_start <= NOW()
                      AND (
                          att.id IS NULL
                          OR att.attendance_status IN ('late', 'absent')
                          OR (
                              att.attendance_status = 'present'
                              AND att.check_in_at IS NULL
                          )
                      )
                      AND ($1 = '' OR a.state_code::text = $1)
                      AND ($2 = '' OR a.lga_code::text = $2)
                    ORDER BY
                        CASE
                            WHEN att.attendance_status = 'absent' THEN 1
                            WHEN att.id IS NULL THEN 2
                            WHEN att.attendance_status = 'late' THEN 3
                            ELSE 4
                        END,
                        a.scheduled_start ASC
                    LIMIT $3 OFFSET $4
                `, [stateCode, lgaCode, limit, offset]);

                const count = await pool.query(`
                    SELECT COUNT(*)::int AS total
                    FROM observer_assignments a
                    LEFT JOIN observer_attendance att
                        ON att.assignment_id = a.id
                    WHERE a.status NOT IN ('cancelled', 'declined')
                      AND a.scheduled_start <= NOW()
                      AND (
                          att.id IS NULL
                          OR att.attendance_status IN ('late', 'absent')
                          OR (
                              att.attendance_status = 'present'
                              AND att.check_in_at IS NULL
                          )
                      )
                      AND ($1 = '' OR a.state_code::text = $1)
                      AND ($2 = '' OR a.lga_code::text = $2)
                `, [stateCode, lgaCode]);

                const total = count.rows[0].total;

                res.json({
                    success: true,
                    summary: {
                        totalExceptions: total,
                        returned: result.rows.length,
                        limit,
                        offset,
                        page: Math.floor(offset / limit) + 1,
                        totalPages: Math.ceil(total / limit)
                    },
                    filters: { stateCode, lgaCode },
                    exceptions: result.rows,
                    notice: 'Missing attendance records indicate missing system records, not independently confirmed physical absence.'
                });
            } catch (error) {
                console.error('Attendance exceptions error:', error);
                res.status(500).json({
                    success: false,
                    message: 'Unable to retrieve attendance exceptions.'
                });
            }
        }
    );

    // END OBSERVER ATTENDANCE EXCEPTIONS MONITOR


    // OBSERVER WORKLOAD INTELLIGENCE
    router.get('/admin/deployment-intelligence/observer-workload',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const limit = Math.min(
                    Math.max(parseInt(req.query.limit, 10) || 100, 1),
                    1000
                );
                const offset = Math.max(
                    parseInt(req.query.offset, 10) || 0,
                    0
                );

                const result = await pool.query(`
                    WITH assignment_stats AS (
                        SELECT
                            observer_user_id,
                            COUNT(*) FILTER (
                                WHERE status IN (
                                    'assigned', 'accepted', 'in_progress'
                                )
                            )::int AS active_assignments,
                            COUNT(*) FILTER (
                                WHERE status = 'assigned'
                            )::int AS awaiting_response,
                            COUNT(*) FILTER (
                                WHERE status = 'accepted'
                            )::int AS accepted_assignments,
                            COUNT(*) FILTER (
                                WHERE status = 'in_progress'
                            )::int AS in_progress_assignments,
                            COUNT(*) FILTER (
                                WHERE status = 'completed'
                                  AND completed_at >= NOW() - INTERVAL '30 days'
                            )::int AS completed_last_30_days,
                            COUNT(*) FILTER (
                                WHERE status IN (
                                    'assigned', 'accepted', 'in_progress'
                                )
                                  AND scheduled_end < NOW()
                            )::int AS overdue_assignments
                        FROM observer_assignments
                        GROUP BY observer_user_id
                    ),
                    observation_stats AS (
                        SELECT
                            observer_user_id,
                            COUNT(*) FILTER (
                                WHERE status IN ('submitted', 'under_review')
                            )::int AS outstanding_reports,
                            COUNT(*) FILTER (
                                WHERE status = 'verified'
                                  AND created_at >= NOW() - INTERVAL '30 days'
                            )::int AS verified_reports_last_30_days,
                            COUNT(*) FILTER (
                                WHERE status = 'rejected'
                                  AND created_at >= NOW() - INTERVAL '30 days'
                            )::int AS rejected_reports_last_30_days
                        FROM polling_unit_observations
                        GROUP BY observer_user_id
                    ),
                    combined AS (
                        SELECT
                            COALESCE(a.observer_user_id, o.observer_user_id)
                                AS observer_user_id,
                            COALESCE(a.active_assignments, 0)
                                AS active_assignments,
                            COALESCE(a.awaiting_response, 0)
                                AS awaiting_response,
                            COALESCE(a.accepted_assignments, 0)
                                AS accepted_assignments,
                            COALESCE(a.in_progress_assignments, 0)
                                AS in_progress_assignments,
                            COALESCE(a.completed_last_30_days, 0)
                                AS completed_last_30_days,
                            COALESCE(a.overdue_assignments, 0)
                                AS overdue_assignments,
                            COALESCE(o.outstanding_reports, 0)
                                AS outstanding_reports,
                            COALESCE(o.verified_reports_last_30_days, 0)
                                AS verified_reports_last_30_days,
                            COALESCE(o.rejected_reports_last_30_days, 0)
                                AS rejected_reports_last_30_days
                        FROM assignment_stats a
                        FULL OUTER JOIN observation_stats o
                            ON o.observer_user_id = a.observer_user_id
                    )
                    SELECT *,
                        CASE
                            WHEN overdue_assignments >= 3
                              OR active_assignments >= 10
                                THEN 'high'
                            WHEN overdue_assignments > 0
                              OR active_assignments >= 6
                              OR outstanding_reports >= 10
                                THEN 'medium'
                            ELSE 'normal'
                        END AS workload_level
                    FROM combined
                    ORDER BY
                        overdue_assignments DESC,
                        active_assignments DESC,
                        outstanding_reports DESC,
                        observer_user_id
                    LIMIT $1 OFFSET $2
                `, [limit, offset]);

                const totals = await pool.query(`
                    SELECT
                        COUNT(*)::int AS total_observers,
                        COUNT(*) FILTER (
                            WHERE active_assignments >= 10
                               OR overdue_assignments >= 3
                        )::int AS high_workload_observers,
                        COUNT(*) FILTER (
                            WHERE overdue_assignments > 0
                        )::int AS observers_with_overdue_assignments,
                        COALESCE(SUM(active_assignments), 0)::int
                            AS active_assignments,
                        COALESCE(SUM(outstanding_reports), 0)::int
                            AS outstanding_reports
                    FROM (
                        SELECT
                            COALESCE(a.observer_user_id, o.observer_user_id)
                                AS observer_user_id,
                            COALESCE(a.active_assignments, 0)
                                AS active_assignments,
                            COALESCE(a.overdue_assignments, 0)
                                AS overdue_assignments,
                            COALESCE(o.outstanding_reports, 0)
                                AS outstanding_reports
                        FROM (
                            SELECT
                                observer_user_id,
                                COUNT(*) FILTER (
                                    WHERE status IN (
                                        'assigned', 'accepted', 'in_progress'
                                    )
                                )::int AS active_assignments,
                                COUNT(*) FILTER (
                                    WHERE status IN (
                                        'assigned', 'accepted', 'in_progress'
                                    )
                                      AND scheduled_end < NOW()
                                )::int AS overdue_assignments
                            FROM observer_assignments
                            GROUP BY observer_user_id
                        ) a
                        FULL OUTER JOIN (
                            SELECT
                                observer_user_id,
                                COUNT(*) FILTER (
                                    WHERE status IN ('submitted', 'under_review')
                                )::int AS outstanding_reports
                            FROM polling_unit_observations
                            GROUP BY observer_user_id
                        ) o ON o.observer_user_id = a.observer_user_id
                    ) workload
                `);

                res.json({
                    success: true,
                    summary: totals.rows[0],
                    pagination: {
                        limit,
                        offset,
                        returned: result.rows.length
                    },
                    observers: result.rows,
                    workloadGuidance: {
                        normal: 'No workload threshold exceeded.',
                        medium: 'Review assignment distribution and outstanding reports.',
                        high: 'Prioritize administrative review and consider redistributing assignments.'
                    },
                    notice: 'Workload levels are operational indicators, not assessments of observer conduct or performance.'
                });
            } catch (error) {
                console.error('Observer workload intelligence error:', error);
                res.status(500).json({
                    success: false,
                    message: 'Unable to retrieve observer workload intelligence.'
                });
            }
        }
    );

    // END OBSERVER WORKLOAD INTELLIGENCE


    // ELECTION OBSERVATION REVIEW QUEUE
    router.get('/admin/deployment-intelligence/review-queue',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const limit = Math.min(
                    Math.max(parseInt(req.query.limit, 10) || 100, 1),
                    1000
                );
                const offset = Math.max(
                    parseInt(req.query.offset, 10) || 0,
                    0
                );

                const allowedStatuses = [
                    'submitted', 'under_review', 'verified', 'rejected'
                ];
                const allowedSeverities = [
                    'critical', 'high', 'medium', 'low'
                ];

                const status = String(req.query.status || '').trim();
                const severity = String(req.query.severity || '').trim();
                const stateCode = String(req.query.stateCode || '').trim();
                const lgaCode = String(req.query.lgaCode || '').trim();

                if (status && !allowedStatuses.includes(status)) {
                    return res.status(400).json({
                        success: false,
                        message: 'Invalid report status filter.'
                    });
                }

                if (severity && !allowedSeverities.includes(severity)) {
                    return res.status(400).json({
                        success: false,
                        message: 'Invalid severity filter.'
                    });
                }

                const params = [status, severity, stateCode, lgaCode];

                const where = `
                    WHERE ($1 = '' OR status = $1)
                      AND ($2 = '' OR severity = $2)
                      AND ($3 = '' OR state_code::text = $3)
                      AND ($4 = '' OR lga_code::text = $4)
                `;

                const [reports, counts] = await Promise.all([
                    pool.query(`
                        SELECT
                            id,
                            observation_reference,
                            observer_user_id,
                            observation_type,
                            title,
                            description,
                            state_code,
                            lga_code,
                            ward_code,
                            polling_unit_code,
                            observed_at,
                            severity,
                            status,
                            created_at,
                            updated_at
                        FROM polling_unit_observations
                        ${where}
                        ORDER BY
                            CASE severity
                                WHEN 'critical' THEN 1
                                WHEN 'high' THEN 2
                                WHEN 'medium' THEN 3
                                WHEN 'low' THEN 4
                                ELSE 5
                            END,
                            CASE status
                                WHEN 'submitted' THEN 1
                                WHEN 'under_review' THEN 2
                                ELSE 3
                            END,
                            created_at ASC
                        LIMIT $5 OFFSET $6
                    `, [...params, limit, offset]),

                    pool.query(`
                        SELECT
                            COUNT(*)::int AS total_reports,
                            COUNT(*) FILTER (
                                WHERE status = 'submitted'
                            )::int AS submitted,
                            COUNT(*) FILTER (
                                WHERE status = 'under_review'
                            )::int AS under_review,
                            COUNT(*) FILTER (
                                WHERE status = 'verified'
                            )::int AS verified,
                            COUNT(*) FILTER (
                                WHERE status = 'rejected'
                            )::int AS rejected,
                            COUNT(*) FILTER (
                                WHERE status IN ('submitted', 'under_review')
                                  AND severity = 'critical'
                            )::int AS critical_pending,
                            COUNT(*) FILTER (
                                WHERE status IN ('submitted', 'under_review')
                                  AND severity = 'high'
                            )::int AS high_pending,
                            COUNT(*) FILTER (
                                WHERE status IN ('submitted', 'under_review')
                                  AND created_at < NOW() - INTERVAL '24 hours'
                            )::int AS pending_over_24_hours
                        FROM polling_unit_observations
                        ${where}
                    `, params)
                ]);

                const total = counts.rows[0].total_reports;

                res.json({
                    success: true,
                    summary: counts.rows[0],
                    pagination: {
                        limit,
                        offset,
                        returned: reports.rows.length,
                        total,
                        page: Math.floor(offset / limit) + 1,
                        totalPages: Math.ceil(total / limit)
                    },
                    filters: {
                        status,
                        severity,
                        stateCode,
                        lgaCode
                    },
                    reports: reports.rows,
                    priorityOrder: [
                        'critical',
                        'high',
                        'medium',
                        'low'
                    ],
                    notice: 'Severity is the submitted report classification. Administrators should review supporting evidence before making verification decisions.'
                });
            } catch (error) {
                console.error('Election observation review queue error:', error);
                res.status(500).json({
                    success: false,
                    message: 'Unable to retrieve the observation review queue.'
                });
            }
        }
    );

    // END ELECTION OBSERVATION REVIEW QUEUE


    // POLLING UNIT INCIDENT INTELLIGENCE
    router.get('/admin/deployment-intelligence/polling-unit-incidents',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const limit = Math.min(
                    Math.max(parseInt(req.query.limit, 10) || 100, 1),
                    1000
                );
                const offset = Math.max(
                    parseInt(req.query.offset, 10) || 0,
                    0
                );

                const stateCode = String(req.query.stateCode || '').trim();
                const lgaCode = String(req.query.lgaCode || '').trim();
                const wardCode = String(req.query.wardCode || '').trim();

                if (
                    !stateCode &&
                    !lgaCode &&
                    !wardCode &&
                    !String(req.query.confirmNational || '').trim()
                ) {
                    return res.status(400).json({
                        success: false,
                        message: 'Provide a state, LGA or ward filter. Use confirmNational=true for a national query.'
                    });
                }

                const filters = [stateCode, lgaCode, wardCode];

                const where = `
                    WHERE ($1 = '' OR state_code::text = $1)
                      AND ($2 = '' OR lga_code::text = $2)
                      AND ($3 = '' OR ward_code::text = $3)
                      AND polling_unit_code IS NOT NULL
                      AND BTRIM(polling_unit_code::text) <> ''
                `;

                const [locations, totals] = await Promise.all([
                    pool.query(`
                        SELECT
                            state_code,
                            lga_code,
                            ward_code,
                            polling_unit_code,
                            COUNT(*)::int AS total_reports,
                            COUNT(*) FILTER (
                                WHERE severity = 'critical'
                            )::int AS critical_reports,
                            COUNT(*) FILTER (
                                WHERE severity = 'high'
                            )::int AS high_reports,
                            COUNT(*) FILTER (
                                WHERE status IN ('submitted', 'under_review')
                            )::int AS pending_reports,
                            COUNT(DISTINCT observer_user_id)::int
                                AS distinct_observers,
                            MAX(observed_at) AS latest_observation,
                            MAX(created_at) AS latest_report_received,
                            (
                                ARRAY_AGG(
                                    status
                                    ORDER BY created_at DESC
                                )
                            )[1] AS latest_report_status,
                            (
                                ARRAY_AGG(
                                    severity
                                    ORDER BY created_at DESC
                                )
                            )[1] AS latest_report_severity
                        FROM polling_unit_observations
                        ${where}
                        GROUP BY
                            state_code,
                            lga_code,
                            ward_code,
                            polling_unit_code
                        ORDER BY
                            COUNT(*) FILTER (
                                WHERE severity = 'critical'
                            ) DESC,
                            COUNT(*) FILTER (
                                WHERE severity = 'high'
                            ) DESC,
                            COUNT(*) DESC,
                            MAX(observed_at) DESC
                        LIMIT $4 OFFSET $5
                    `, [...filters, limit, offset]),

                    pool.query(`
                        SELECT
                            COUNT(*)::int AS polling_units_with_reports,
                            COUNT(*) FILTER (
                                WHERE critical_reports > 0
                            )::int AS polling_units_with_critical_reports,
                            COUNT(*) FILTER (
                                WHERE high_reports > 0
                            )::int AS polling_units_with_high_reports,
                            COALESCE(SUM(total_reports), 0)::int
                                AS total_reports,
                            COALESCE(SUM(pending_reports), 0)::int
                                AS pending_reports
                        FROM (
                            SELECT
                                polling_unit_code,
                                COUNT(*)::int AS total_reports,
                                COUNT(*) FILTER (
                                    WHERE severity = 'critical'
                                )::int AS critical_reports,
                                COUNT(*) FILTER (
                                    WHERE severity = 'high'
                                )::int AS high_reports,
                                COUNT(*) FILTER (
                                    WHERE status IN ('submitted', 'under_review')
                                )::int AS pending_reports
                            FROM polling_unit_observations
                            ${where}
                            GROUP BY
                                state_code,
                                lga_code,
                                ward_code,
                                polling_unit_code
                        ) grouped_locations
                    `, filters)
                ]);

                const total = totals.rows[0].polling_units_with_reports;

                res.json({
                    success: true,
                    summary: totals.rows[0],
                    pagination: {
                        limit,
                        offset,
                        returned: locations.rows.length,
                        total,
                        page: Math.floor(offset / limit) + 1,
                        totalPages: Math.ceil(total / limit)
                    },
                    filters: {
                        stateCode,
                        lgaCode,
                        wardCode
                    },
                    pollingUnits: locations.rows,
                    notice: 'These are polling units represented in submitted observation records, not a complete national polling-unit registry or a measure of all polling units.'
                });
            } catch (error) {
                console.error('Polling unit incident intelligence error:', error);
                res.status(500).json({
                    success: false,
                    message: 'Unable to retrieve polling-unit incident intelligence.'
                });
            }
        }
    );

    // END POLLING UNIT INCIDENT INTELLIGENCE


    // NATIONAL ELECTION INCIDENT TRENDS
    router.get('/admin/deployment-intelligence/incident-trends',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const parsedDays = parseInt(req.query.days, 10);
                const days = Math.min(
                    Math.max(Number.isFinite(parsedDays) ? parsedDays : 30, 7),
                    365
                );

                const stateCode = String(req.query.stateCode || '').trim();

                const result = await pool.query(`
                    WITH calendar AS (
                        SELECT generate_series(
                            CURRENT_DATE - (($1::int - 1) * INTERVAL '1 day'),
                            CURRENT_DATE,
                            INTERVAL '1 day'
                        )::date AS report_date
                    ),
                    daily AS (
                        SELECT
                            created_at::date AS report_date,
                            COUNT(*)::int AS total_reports,
                            COUNT(*) FILTER (
                                WHERE severity = 'critical'
                            )::int AS critical,
                            COUNT(*) FILTER (
                                WHERE severity = 'high'
                            )::int AS high,
                            COUNT(*) FILTER (
                                WHERE severity = 'medium'
                            )::int AS medium,
                            COUNT(*) FILTER (
                                WHERE severity = 'low'
                            )::int AS low,
                            COUNT(*) FILTER (
                                WHERE status = 'submitted'
                            )::int AS submitted,
                            COUNT(*) FILTER (
                                WHERE status = 'under_review'
                            )::int AS under_review,
                            COUNT(*) FILTER (
                                WHERE status = 'verified'
                            )::int AS verified,
                            COUNT(*) FILTER (
                                WHERE status = 'rejected'
                            )::int AS rejected,
                            COUNT(DISTINCT observer_user_id)::int
                                AS reporting_observers
                        FROM polling_unit_observations
                        WHERE created_at >= CURRENT_DATE
                              - (($1::int - 1) * INTERVAL '1 day')
                          AND created_at < CURRENT_DATE + INTERVAL '1 day'
                          AND ($2 = '' OR state_code::text = $2)
                        GROUP BY created_at::date
                    )
                    SELECT
                        calendar.report_date,
                        COALESCE(daily.total_reports, 0)::int AS total_reports,
                        COALESCE(daily.critical, 0)::int AS critical,
                        COALESCE(daily.high, 0)::int AS high,
                        COALESCE(daily.medium, 0)::int AS medium,
                        COALESCE(daily.low, 0)::int AS low,
                        COALESCE(daily.submitted, 0)::int AS submitted,
                        COALESCE(daily.under_review, 0)::int AS under_review,
                        COALESCE(daily.verified, 0)::int AS verified,
                        COALESCE(daily.rejected, 0)::int AS rejected,
                        COALESCE(daily.reporting_observers, 0)::int
                            AS reporting_observers
                    FROM calendar
                    LEFT JOIN daily
                        ON daily.report_date = calendar.report_date
                    ORDER BY calendar.report_date ASC
                `, [days, stateCode]);

                const summary = result.rows.reduce((acc, row) => {
                    acc.totalReports += row.total_reports;
                    acc.critical += row.critical;
                    acc.high += row.high;
                    acc.medium += row.medium;
                    acc.low += row.low;
                    acc.submitted += row.submitted;
                    acc.underReview += row.under_review;
                    acc.verified += row.verified;
                    acc.rejected += row.rejected;
                    return acc;
                }, {
                    totalReports: 0,
                    critical: 0,
                    high: 0,
                    medium: 0,
                    low: 0,
                    submitted: 0,
                    underReview: 0,
                    verified: 0,
                    rejected: 0
                });

                res.json({
                    success: true,
                    period: {
                        days,
                        startDate: result.rows[0]?.report_date || null,
                        endDate: result.rows[result.rows.length - 1]?.report_date || null
                    },
                    filters: { stateCode },
                    summary,
                    dailyTrends: result.rows,
                    notice: 'Report trends reflect records received by this platform. They do not independently establish the occurrence or electoral impact of an incident.'
                });
            } catch (error) {
                console.error('National election incident trends error:', error);
                res.status(500).json({
                    success: false,
                    message: 'Unable to retrieve election incident trends.'
                });
            }
        }
    );

    // END NATIONAL ELECTION INCIDENT TRENDS


    // UNIFIED NATIONAL INTELLIGENCE DASHBOARD
    router.get('/admin/deployment-intelligence/dashboard',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const [assignments, attendance, observations, activity] =
                    await Promise.all([
                        pool.query(`
                            SELECT
                                COUNT(*)::int AS total_assignments,
                                COUNT(*) FILTER (
                                    WHERE status IN (
                                        'assigned', 'accepted', 'in_progress'
                                    )
                                )::int AS active_assignments,
                                COUNT(*) FILTER (
                                    WHERE status = 'assigned'
                                )::int AS awaiting_response,
                                COUNT(*) FILTER (
                                    WHERE status = 'in_progress'
                                )::int AS in_progress,
                                COUNT(*) FILTER (
                                    WHERE status = 'completed'
                                )::int AS completed,
                                COUNT(*) FILTER (
                                    WHERE status IN (
                                        'assigned', 'accepted', 'in_progress'
                                    )
                                    AND scheduled_end < NOW()
                                )::int AS overdue,
                                COUNT(DISTINCT observer_user_id)::int
                                    AS assigned_observers
                            FROM observer_assignments
                        `),

                        pool.query(`
                            SELECT
                                COUNT(*)::int AS attendance_records,
                                COUNT(*) FILTER (
                                    WHERE attendance_status = 'present'
                                )::int AS present,
                                COUNT(*) FILTER (
                                    WHERE attendance_status = 'late'
                                )::int AS late,
                                COUNT(*) FILTER (
                                    WHERE attendance_status = 'absent'
                                )::int AS absent,
                                COUNT(*) FILTER (
                                    WHERE attendance_status = 'checked_out'
                                )::int AS checked_out,
                                COUNT(*) FILTER (
                                    WHERE check_in_at IS NOT NULL
                                      AND check_out_at IS NULL
                                )::int AS currently_checked_in
                            FROM observer_attendance
                        `),

                        pool.query(`
                            SELECT
                                COUNT(*)::int AS total_reports,
                                COUNT(*) FILTER (
                                    WHERE status = 'submitted'
                                )::int AS submitted,
                                COUNT(*) FILTER (
                                    WHERE status = 'under_review'
                                )::int AS under_review,
                                COUNT(*) FILTER (
                                    WHERE status = 'verified'
                                )::int AS verified,
                                COUNT(*) FILTER (
                                    WHERE status = 'rejected'
                                )::int AS rejected,
                                COUNT(*) FILTER (
                                    WHERE severity = 'critical'
                                      AND status IN ('submitted', 'under_review')
                                )::int AS critical_pending,
                                COUNT(*) FILTER (
                                    WHERE severity = 'high'
                                      AND status IN ('submitted', 'under_review')
                                )::int AS high_pending,
                                COUNT(DISTINCT polling_unit_code)::int
                                    AS polling_units_with_reports,
                                COUNT(DISTINCT observer_user_id)::int
                                    AS reporting_observers
                            FROM polling_unit_observations
                        `),

                        pool.query(`
                            SELECT
                                COUNT(*) FILTER (
                                    WHERE created_at >= NOW() - INTERVAL '24 hours'
                                )::int AS reports_last_24_hours,
                                COUNT(*) FILTER (
                                    WHERE created_at >= NOW() - INTERVAL '7 days'
                                )::int AS reports_last_7_days,
                                COUNT(DISTINCT observer_user_id) FILTER (
                                    WHERE created_at >= NOW() - INTERVAL '7 days'
                                )::int AS active_reporting_observers_7_days
                            FROM polling_unit_observations
                        `)
                    ]);

                res.json({
                    success: true,
                    generatedAt: new Date().toISOString(),
                    nationalOverview: {
                        assignments: assignments.rows[0],
                        attendance: attendance.rows[0],
                        observations: observations.rows[0],
                        recentActivity: activity.rows[0]
                    },
                    dataIntegrityNotice: {
                        pollingUnitCoverage: 'Polling-unit figures count locations represented in observation records only. They do not represent verified national polling-unit coverage.',
                        attendance: 'Attendance records are system records and do not independently prove physical presence.',
                        incidents: 'Observation reports are submitted records and require appropriate review before being treated as verified incidents.'
                    }
                });
            } catch (error) {
                console.error('Unified national intelligence dashboard error:', error);
                res.status(500).json({
                    success: false,
                    message: 'Unable to retrieve the national intelligence dashboard.'
                });
            }
        }
    );

    // END UNIFIED NATIONAL INTELLIGENCE DASHBOARD


    // NATIONAL STATE COMPARISON INTELLIGENCE
    router.get('/admin/deployment-intelligence/state-comparison',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const result = await pool.query(`
                    WITH assignment_stats AS (
                        SELECT
                            state_code,
                            COUNT(*)::int AS total_assignments,
                            COUNT(*) FILTER (
                                WHERE status IN (
                                    'assigned', 'accepted', 'in_progress'
                                )
                            )::int AS active_assignments,
                            COUNT(*) FILTER (
                                WHERE status = 'completed'
                            )::int AS completed_assignments,
                            COUNT(*) FILTER (
                                WHERE status IN (
                                    'assigned', 'accepted', 'in_progress'
                                )
                                AND scheduled_end < NOW()
                            )::int AS overdue_assignments,
                            COUNT(DISTINCT observer_user_id)::int
                                AS assigned_observers
                        FROM observer_assignments
                        WHERE state_code IS NOT NULL
                        GROUP BY state_code
                    ),
                    observation_stats AS (
                        SELECT
                            state_code,
                            COUNT(*)::int AS total_reports,
                            COUNT(*) FILTER (
                                WHERE status = 'submitted'
                            )::int AS submitted_reports,
                            COUNT(*) FILTER (
                                WHERE status = 'under_review'
                            )::int AS reports_under_review,
                            COUNT(*) FILTER (
                                WHERE status = 'verified'
                            )::int AS verified_reports,
                            COUNT(*) FILTER (
                                WHERE status = 'rejected'
                            )::int AS rejected_reports,
                            COUNT(*) FILTER (
                                WHERE severity = 'critical'
                            )::int AS critical_reports,
                            COUNT(*) FILTER (
                                WHERE severity = 'high'
                            )::int AS high_reports,
                            COUNT(DISTINCT observer_user_id)::int
                                AS reporting_observers,
                            COUNT(DISTINCT (
                                lga_code::text || ':' ||
                                ward_code::text || ':' ||
                                polling_unit_code::text
                            )) FILTER (
                                WHERE lga_code IS NOT NULL
                                  AND ward_code IS NOT NULL
                                  AND polling_unit_code IS NOT NULL
                            )::int AS distinct_polling_units_reported
                        FROM polling_unit_observations
                        WHERE state_code IS NOT NULL
                        GROUP BY state_code
                    ),
                    state_codes AS (
                        SELECT state_code FROM assignment_stats
                        UNION
                        SELECT state_code FROM observation_stats
                    )
                    SELECT
                        s.state_code,
                        COALESCE(a.total_assignments, 0)::int
                            AS total_assignments,
                        COALESCE(a.active_assignments, 0)::int
                            AS active_assignments,
                        COALESCE(a.completed_assignments, 0)::int
                            AS completed_assignments,
                        COALESCE(a.overdue_assignments, 0)::int
                            AS overdue_assignments,
                        COALESCE(a.assigned_observers, 0)::int
                            AS assigned_observers,
                        COALESCE(o.total_reports, 0)::int
                            AS total_reports,
                        COALESCE(o.submitted_reports, 0)::int
                            AS submitted_reports,
                        COALESCE(o.reports_under_review, 0)::int
                            AS reports_under_review,
                        COALESCE(o.verified_reports, 0)::int
                            AS verified_reports,
                        COALESCE(o.rejected_reports, 0)::int
                            AS rejected_reports,
                        COALESCE(o.critical_reports, 0)::int
                            AS critical_reports,
                        COALESCE(o.high_reports, 0)::int
                            AS high_reports,
                        COALESCE(o.reporting_observers, 0)::int
                            AS reporting_observers,
                        COALESCE(o.distinct_polling_units_reported, 0)::int
                            AS distinct_polling_units_reported
                    FROM state_codes s
                    LEFT JOIN assignment_stats a
                        ON a.state_code = s.state_code
                    LEFT JOIN observation_stats o
                        ON o.state_code = s.state_code
                    ORDER BY
                        COALESCE(o.critical_reports, 0) DESC,
                        COALESCE(o.high_reports, 0) DESC,
                        COALESCE(o.total_reports, 0) DESC,
                        s.state_code
                `);

                const national = result.rows.reduce((sum, row) => {
                    for (const key of [
                        'total_assignments',
                        'active_assignments',
                        'completed_assignments',
                        'overdue_assignments',
                        'total_reports',
                        'submitted_reports',
                        'reports_under_review',
                        'verified_reports',
                        'rejected_reports',
                        'critical_reports',
                        'high_reports'
                    ]) {
                        sum[key] += Number(row[key] || 0);
                    }
                    return sum;
                }, {
                    total_assignments: 0,
                    active_assignments: 0,
                    completed_assignments: 0,
                    overdue_assignments: 0,
                    total_reports: 0,
                    submitted_reports: 0,
                    reports_under_review: 0,
                    verified_reports: 0,
                    rejected_reports: 0,
                    critical_reports: 0,
                    high_reports: 0
                });

                res.json({
                    success: true,
                    generatedAt: new Date().toISOString(),
                    summary: {
                        statesWithPlatformRecords: result.rows.length,
                        ...national
                    },
                    states: result.rows,
                    notice: 'Only states represented in observer assignments or submitted observation records appear. These figures do not establish complete state or polling-unit coverage.'
                });
            } catch (error) {
                console.error('State comparison intelligence error:', error);
                res.status(500).json({
                    success: false,
                    message: 'Unable to retrieve state comparison intelligence.'
                });
            }
        }
    );

    // END NATIONAL STATE COMPARISON INTELLIGENCE


    // LGA-LEVEL ELECTION MONITORING INTELLIGENCE
    router.get('/admin/deployment-intelligence/lga-comparison',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const stateCode = String(req.query.stateCode || '').trim();

                if (!stateCode) {
                    return res.status(400).json({
                        success: false,
                        message: 'A stateCode is required for LGA comparison.'
                    });
                }

                const limit = Math.min(
                    Math.max(parseInt(req.query.limit, 10) || 100, 1),
                    1000
                );

                const offset = Math.max(
                    parseInt(req.query.offset, 10) || 0,
                    0
                );

                const result = await pool.query(`
                    WITH assignment_stats AS (
                        SELECT
                            lga_code,
                            COUNT(*)::int AS total_assignments,
                            COUNT(*) FILTER (
                                WHERE status IN (
                                    'assigned', 'accepted', 'in_progress'
                                )
                            )::int AS active_assignments,
                            COUNT(*) FILTER (
                                WHERE status = 'completed'
                            )::int AS completed_assignments,
                            COUNT(*) FILTER (
                                WHERE status IN (
                                    'assigned', 'accepted', 'in_progress'
                                )
                                AND scheduled_end < NOW()
                            )::int AS overdue_assignments,
                            COUNT(DISTINCT observer_user_id)::int
                                AS assigned_observers
                        FROM observer_assignments
                        WHERE state_code::text = $1
                          AND lga_code IS NOT NULL
                        GROUP BY lga_code
                    ),
                    observation_stats AS (
                        SELECT
                            lga_code,
                            COUNT(*)::int AS total_reports,
                            COUNT(*) FILTER (
                                WHERE status = 'submitted'
                            )::int AS submitted_reports,
                            COUNT(*) FILTER (
                                WHERE status = 'under_review'
                            )::int AS reports_under_review,
                            COUNT(*) FILTER (
                                WHERE status = 'verified'
                            )::int AS verified_reports,
                            COUNT(*) FILTER (
                                WHERE status = 'rejected'
                            )::int AS rejected_reports,
                            COUNT(*) FILTER (
                                WHERE severity = 'critical'
                            )::int AS critical_reports,
                            COUNT(*) FILTER (
                                WHERE severity = 'high'
                            )::int AS high_reports,
                            COUNT(DISTINCT observer_user_id)::int
                                AS reporting_observers,
                            COUNT(DISTINCT (
                                ward_code::text || ':' ||
                                polling_unit_code::text
                            )) FILTER (
                                WHERE ward_code IS NOT NULL
                                  AND polling_unit_code IS NOT NULL
                            )::int AS polling_units_with_reports
                        FROM polling_unit_observations
                        WHERE state_code::text = $1
                          AND lga_code IS NOT NULL
                        GROUP BY lga_code
                    ),
                    lga_codes AS (
                        SELECT lga_code FROM assignment_stats
                        UNION
                        SELECT lga_code FROM observation_stats
                    ),
                    combined AS (
                        SELECT
                            l.lga_code,
                            COALESCE(a.total_assignments, 0)::int
                                AS total_assignments,
                            COALESCE(a.active_assignments, 0)::int
                                AS active_assignments,
                            COALESCE(a.completed_assignments, 0)::int
                                AS completed_assignments,
                            COALESCE(a.overdue_assignments, 0)::int
                                AS overdue_assignments,
                            COALESCE(a.assigned_observers, 0)::int
                                AS assigned_observers,
                            COALESCE(o.total_reports, 0)::int
                                AS total_reports,
                            COALESCE(o.submitted_reports, 0)::int
                                AS submitted_reports,
                            COALESCE(o.reports_under_review, 0)::int
                                AS reports_under_review,
                            COALESCE(o.verified_reports, 0)::int
                                AS verified_reports,
                            COALESCE(o.rejected_reports, 0)::int
                                AS rejected_reports,
                            COALESCE(o.critical_reports, 0)::int
                                AS critical_reports,
                            COALESCE(o.high_reports, 0)::int
                                AS high_reports,
                            COALESCE(o.reporting_observers, 0)::int
                                AS reporting_observers,
                            COALESCE(o.polling_units_with_reports, 0)::int
                                AS polling_units_with_reports
                        FROM lga_codes l
                        LEFT JOIN assignment_stats a
                            ON a.lga_code = l.lga_code
                        LEFT JOIN observation_stats o
                            ON o.lga_code = l.lga_code
                    )
                    SELECT *,
                        COUNT(*) OVER()::int AS total_lgas
                    FROM combined
                    ORDER BY
                        critical_reports DESC,
                        high_reports DESC,
                        overdue_assignments DESC,
                        total_reports DESC,
                        lga_code
                    LIMIT $2 OFFSET $3
                `, [stateCode, limit, offset]);

                const total = result.rows.length
                    ? result.rows[0].total_lgas
                    : 0;

                const lgas = result.rows.map(({ total_lgas, ...row }) => row);

                const summary = lgas.reduce((sum, row) => {
                    for (const key of [
                        'total_assignments',
                        'active_assignments',
                        'completed_assignments',
                        'overdue_assignments',
                        'total_reports',
                        'submitted_reports',
                        'reports_under_review',
                        'verified_reports',
                        'rejected_reports',
                        'critical_reports',
                        'high_reports'
                    ]) {
                        sum[key] += Number(row[key] || 0);
                    }
                    return sum;
                }, {
                    total_assignments: 0,
                    active_assignments: 0,
                    completed_assignments: 0,
                    overdue_assignments: 0,
                    total_reports: 0,
                    submitted_reports: 0,
                    reports_under_review: 0,
                    verified_reports: 0,
                    rejected_reports: 0,
                    critical_reports: 0,
                    high_reports: 0
                });

                res.json({
                    success: true,
                    stateCode,
                    summary,
                    pagination: {
                        limit,
                        offset,
                        returned: lgas.length,
                        total,
                        page: Math.floor(offset / limit) + 1,
                        totalPages: Math.ceil(total / limit)
                    },
                    lgas,
                    notice: 'Only LGAs represented in platform assignment or observation records appear. This is not a complete electoral coverage register.'
                });
            } catch (error) {
                console.error('LGA comparison intelligence error:', error);
                res.status(500).json({
                    success: false,
                    message: 'Unable to retrieve LGA comparison intelligence.'
                });
            }
        }
    );

    // END LGA-LEVEL ELECTION MONITORING INTELLIGENCE


    // WARD-LEVEL ELECTION MONITORING INTELLIGENCE
    router.get('/admin/deployment-intelligence/ward-comparison',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const stateCode = String(req.query.stateCode || '').trim();
                const lgaCode = String(req.query.lgaCode || '').trim();

                if (!stateCode || !lgaCode) {
                    return res.status(400).json({
                        success: false,
                        message: 'Both stateCode and lgaCode are required.'
                    });
                }

                const limit = Math.min(
                    Math.max(parseInt(req.query.limit, 10) || 100, 1),
                    1000
                );

                const offset = Math.max(
                    parseInt(req.query.offset, 10) || 0,
                    0
                );

                const result = await pool.query(`
                    WITH assignment_stats AS (
                        SELECT
                            ward_code,
                            COUNT(*)::int AS total_assignments,
                            COUNT(*) FILTER (
                                WHERE status IN (
                                    'assigned', 'accepted', 'in_progress'
                                )
                            )::int AS active_assignments,
                            COUNT(*) FILTER (
                                WHERE status = 'completed'
                            )::int AS completed_assignments,
                            COUNT(*) FILTER (
                                WHERE status IN (
                                    'assigned', 'accepted', 'in_progress'
                                )
                                AND scheduled_end < NOW()
                            )::int AS overdue_assignments,
                            COUNT(DISTINCT observer_user_id)::int
                                AS assigned_observers
                        FROM observer_assignments
                        WHERE state_code::text = $1
                          AND lga_code::text = $2
                          AND ward_code IS NOT NULL
                        GROUP BY ward_code
                    ),
                    observation_stats AS (
                        SELECT
                            ward_code,
                            COUNT(*)::int AS total_reports,
                            COUNT(*) FILTER (
                                WHERE status = 'submitted'
                            )::int AS submitted_reports,
                            COUNT(*) FILTER (
                                WHERE status = 'under_review'
                            )::int AS reports_under_review,
                            COUNT(*) FILTER (
                                WHERE status = 'verified'
                            )::int AS verified_reports,
                            COUNT(*) FILTER (
                                WHERE status = 'rejected'
                            )::int AS rejected_reports,
                            COUNT(*) FILTER (
                                WHERE severity = 'critical'
                            )::int AS critical_reports,
                            COUNT(*) FILTER (
                                WHERE severity = 'high'
                            )::int AS high_reports,
                            COUNT(DISTINCT observer_user_id)::int
                                AS reporting_observers,
                            COUNT(DISTINCT polling_unit_code)::int
                                AS polling_units_with_reports
                        FROM polling_unit_observations
                        WHERE state_code::text = $1
                          AND lga_code::text = $2
                          AND ward_code IS NOT NULL
                        GROUP BY ward_code
                    ),
                    ward_codes AS (
                        SELECT ward_code FROM assignment_stats
                        UNION
                        SELECT ward_code FROM observation_stats
                    ),
                    combined AS (
                        SELECT
                            w.ward_code,
                            COALESCE(a.total_assignments, 0)::int
                                AS total_assignments,
                            COALESCE(a.active_assignments, 0)::int
                                AS active_assignments,
                            COALESCE(a.completed_assignments, 0)::int
                                AS completed_assignments,
                            COALESCE(a.overdue_assignments, 0)::int
                                AS overdue_assignments,
                            COALESCE(a.assigned_observers, 0)::int
                                AS assigned_observers,
                            COALESCE(o.total_reports, 0)::int
                                AS total_reports,
                            COALESCE(o.submitted_reports, 0)::int
                                AS submitted_reports,
                            COALESCE(o.reports_under_review, 0)::int
                                AS reports_under_review,
                            COALESCE(o.verified_reports, 0)::int
                                AS verified_reports,
                            COALESCE(o.rejected_reports, 0)::int
                                AS rejected_reports,
                            COALESCE(o.critical_reports, 0)::int
                                AS critical_reports,
                            COALESCE(o.high_reports, 0)::int
                                AS high_reports,
                            COALESCE(o.reporting_observers, 0)::int
                                AS reporting_observers,
                            COALESCE(o.polling_units_with_reports, 0)::int
                                AS polling_units_with_reports
                        FROM ward_codes w
                        LEFT JOIN assignment_stats a
                            ON a.ward_code = w.ward_code
                        LEFT JOIN observation_stats o
                            ON o.ward_code = w.ward_code
                    )
                    SELECT *,
                        COUNT(*) OVER()::int AS total_wards
                    FROM combined
                    ORDER BY
                        critical_reports DESC,
                        high_reports DESC,
                        overdue_assignments DESC,
                        total_reports DESC,
                        ward_code
                    LIMIT $3 OFFSET $4
                `, [stateCode, lgaCode, limit, offset]);

                const total = result.rows.length
                    ? result.rows[0].total_wards
                    : 0;

                const wards = result.rows.map(
                    ({ total_wards, ...row }) => row
                );

                res.json({
                    success: true,
                    filters: { stateCode, lgaCode },
                    pagination: {
                        limit,
                        offset,
                        returned: wards.length,
                        total,
                        page: Math.floor(offset / limit) + 1,
                        totalPages: Math.ceil(total / limit)
                    },
                    wards,
                    notice: 'Only wards represented in platform assignment or observation records appear. These records do not establish complete ward or polling-unit coverage.'
                });
            } catch (error) {
                console.error('Ward comparison intelligence error:', error);
                res.status(500).json({
                    success: false,
                    message: 'Unable to retrieve ward comparison intelligence.'
                });
            }
        }
    );

    // END WARD-LEVEL ELECTION MONITORING INTELLIGENCE


    // ELECTION EVIDENCE REVIEW INTELLIGENCE
    router.get(
        '/admin/deployment-intelligence/reports/:reportId',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const reportId = String(req.params.reportId || '').trim();

                if (!reportId || reportId.length > 100) {
                    return res.status(400).json({
                        success: false,
                        message: 'A valid report ID is required.'
                    });
                }

                const result = await pool.query(`
                    SELECT
                        id,
                        observation_reference,
                        observer_user_id,
                        observation_type,
                        title,
                        description,
                        state_code,
                        lga_code,
                        ward_code,
                        polling_unit_code,
                        observed_at,
                        latitude,
                        longitude,
                        voter_count,
                        accredited_voter_count,
                        severity,
                        evidence,
                        status,
                        reviewed_by,
                        reviewed_at,
                        review_notes,
                        created_at,
                        updated_at
                    FROM polling_unit_observations
                    WHERE id::text = $1
                    LIMIT 1
                `, [reportId]);

                if (!result.rows.length) {
                    return res.status(404).json({
                        success: false,
                        message: 'Observation report not found.'
                    });
                }

                const report = result.rows[0];

                res.json({
                    success: true,
                    report,
                    evidenceReviewGuidance: {
                        evidence: 'Examine submitted supporting evidence and its relevance to the reported observation.',
                        location: 'Compare the reported electoral location with the available supporting information.',
                        verification: 'A report should not be treated as independently verified merely because it has been submitted.',
                        privacy: 'Handle observer information and evidence according to the platform access and privacy rules.'
                    }
                });
            } catch (error) {
                console.error('Evidence review intelligence error:', error);
                res.status(500).json({
                    success: false,
                    message: 'Unable to retrieve the observation report.'
                });
            }
        }
    );

    // END ELECTION EVIDENCE REVIEW INTELLIGENCE


    // ADMINISTRATOR REPORT VERIFICATION AND REVIEW DECISIONS
    router.post(
        '/admin/deployment-intelligence/reports/:reportId/review',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const reportId = String(req.params.reportId || '').trim();
                const status = String(req.body?.status || '').trim().toLowerCase();
                const reviewNotes = String(req.body?.reviewNotes || '').trim();

                const allowedStatuses = [
                    'under_review',
                    'verified',
                    'rejected'
                ];

                if (!reportId || reportId.length > 100) {
                    return res.status(400).json({
                        success: false,
                        message: 'A valid report ID is required.'
                    });
                }

                if (!allowedStatuses.includes(status)) {
                    return res.status(400).json({
                        success: false,
                        message: 'Status must be under_review, verified, or rejected.'
                    });
                }

                if (reviewNotes.length > 5000) {
                    return res.status(400).json({
                        success: false,
                        message: 'Review notes cannot exceed 5,000 characters.'
                    });
                }

                if ((status === 'verified' || status === 'rejected') && !reviewNotes) {
                    return res.status(400).json({
                        success: false,
                        message: 'Review notes are required for verification or rejection.'
                    });
                }

                const adminId =
                    req.user?.id ??
                    req.user?.userId ??
                    req.user?.user_id ??
                    null;

                const result = await pool.query(`
                    UPDATE polling_unit_observations
                    SET
                        status = $2,
                        reviewed_by = $3,
                        reviewed_at = NOW(),
                        review_notes = $4,
                        updated_at = NOW()
                    WHERE id::text = $1
                      AND status IN ('submitted', 'under_review')
                    RETURNING
                        id,
                        observation_reference,
                        status,
                        reviewed_by,
                        reviewed_at,
                        review_notes,
                        updated_at
                `, [
                    reportId,
                    status,
                    adminId,
                    reviewNotes || null
                ]);

                if (!result.rows.length) {
                    const existing = await pool.query(`
                        SELECT id, status
                        FROM polling_unit_observations
                        WHERE id::text = $1
                        LIMIT 1
                    `, [reportId]);

                    if (!existing.rows.length) {
                        return res.status(404).json({
                            success: false,
                            message: 'Observation report not found.'
                        });
                    }

                    return res.status(409).json({
                        success: false,
                        message: 'This report has already been finalised and cannot be reviewed again through this endpoint.',
                        currentStatus: existing.rows[0].status
                    });
                }

                return res.json({
                    success: true,
                    message: 'Observation report review decision saved.',
                    report: result.rows[0]
                });
            } catch (error) {
                console.error('Administrator report review error:', error);

                return res.status(500).json({
                    success: false,
                    message: 'Unable to save the report review decision.'
                });
            }
        }
    );

    // END ADMINISTRATOR REPORT VERIFICATION AND REVIEW DECISIONS


    // OBSERVATION REVIEW AUDIT HISTORY API
    router.get(
        '/admin/deployment-intelligence/reports/:reportId/audit-history',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const reportId = String(req.params.reportId || '').trim();

                if (!reportId || reportId.length > 100) {
                    return res.status(400).json({
                        success: false,
                        message: 'A valid report ID is required.'
                    });
                }

                const report = await pool.query(`
                    SELECT id, observation_reference, status
                    FROM polling_unit_observations
                    WHERE id::text = $1
                    LIMIT 1
                `, [reportId]);

                if (!report.rows.length) {
                    return res.status(404).json({
                        success: false,
                        message: 'Observation report not found.'
                    });
                }

                const history = await pool.query(`
                    SELECT
                        id,
                        report_id,
                        observation_reference,
                        action,
                        previous_status,
                        new_status,
                        previous_reviewed_by,
                        new_reviewed_by,
                        previous_review_notes,
                        new_review_notes,
                        changed_at
                    FROM observation_review_audit
                    WHERE report_id = $1
                    ORDER BY changed_at DESC, id DESC
                    LIMIT 1000
                `, [reportId]);

                return res.json({
                    success: true,
                    report: report.rows[0],
                    total: history.rowCount,
                    history: history.rows
                });
            } catch (error) {
                console.error('Observation audit history error:', error);

                return res.status(500).json({
                    success: false,
                    message: 'Unable to retrieve observation review history.'
                });
            }
        }
    );

    // END OBSERVATION REVIEW AUDIT HISTORY API


    // NATIONAL OBSERVATION REVIEW AUDIT MONITOR
    router.get(
        '/admin/deployment-intelligence/audit-monitor',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const reportId = String(req.query.reportId || '').trim();
                const decision = String(req.query.decision || '').trim().toLowerCase();
                const from = String(req.query.from || '').trim();
                const to = String(req.query.to || '').trim();

                const limit = Math.min(
                    Math.max(parseInt(req.query.limit, 10) || 100, 1),
                    1000
                );

                const offset = Math.max(
                    parseInt(req.query.offset, 10) || 0,
                    0
                );

                const conditions = [];
                const values = [];

                if (reportId) {
                    values.push(reportId);
                    conditions.push(`report_id = $${values.length}`);
                }

                if (decision) {
                    if (!['submitted', 'under_review', 'verified', 'rejected'].includes(decision)) {
                        return res.status(400).json({
                            success: false,
                            message: 'Invalid decision filter.'
                        });
                    }

                    values.push(decision);
                    conditions.push(`new_status = $${values.length}`);
                }

                if (from) {
                    if (Number.isNaN(Date.parse(from))) {
                        return res.status(400).json({
                            success: false,
                            message: 'Invalid from date.'
                        });
                    }

                    values.push(from);
                    conditions.push(`changed_at >= $${values.length}::timestamptz`);
                }

                if (to) {
                    if (Number.isNaN(Date.parse(to))) {
                        return res.status(400).json({
                            success: false,
                            message: 'Invalid to date.'
                        });
                    }

                    values.push(to);
                    conditions.push(`changed_at <= $${values.length}::timestamptz`);
                }

                const where = conditions.length
                    ? `WHERE ${conditions.join(' AND ')}`
                    : '';

                const countResult = await pool.query(`
                    SELECT COUNT(*)::INTEGER AS total
                    FROM observation_review_audit
                    ${where}
                `, values);

                const pageValues = [...values, limit, offset];

                const history = await pool.query(`
                    SELECT
                        id,
                        report_id,
                        observation_reference,
                        action,
                        previous_status,
                        new_status,
                        previous_reviewed_by,
                        new_reviewed_by,
                        previous_review_notes,
                        new_review_notes,
                        changed_at
                    FROM observation_review_audit
                    ${where}
                    ORDER BY changed_at DESC, id DESC
                    LIMIT $${values.length + 1}
                    OFFSET $${values.length + 2}
                `, pageValues);

                return res.json({
                    success: true,
                    total: countResult.rows[0].total,
                    limit,
                    offset,
                    hasMore: offset + history.rows.length < countResult.rows[0].total,
                    history: history.rows
                });
            } catch (error) {
                console.error('National audit monitor error:', error);

                return res.status(500).json({
                    success: false,
                    message: 'Unable to retrieve the national review audit.'
                });
            }
        }
    );

    // END NATIONAL OBSERVATION REVIEW AUDIT MONITOR


    // ADMINISTRATOR AUDIT ANALYTICS
    router.get(
        '/admin/deployment-intelligence/audit-analytics',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const days = Math.min(
                    Math.max(parseInt(req.query.days, 10) || 30, 7),
                    365
                );

                const [statusResult, activityResult, reviewResult] =
                    await Promise.all([
                        pool.query(`
                            SELECT
                                COUNT(*)::INTEGER AS total_reports,
                                COUNT(*) FILTER (
                                    WHERE status = 'submitted'
                                )::INTEGER AS submitted,
                                COUNT(*) FILTER (
                                    WHERE status = 'under_review'
                                )::INTEGER AS under_review,
                                COUNT(*) FILTER (
                                    WHERE status = 'verified'
                                )::INTEGER AS verified,
                                COUNT(*) FILTER (
                                    WHERE status = 'rejected'
                                )::INTEGER AS rejected
                            FROM polling_unit_observations
                        `),

                        pool.query(`
                            SELECT
                                DATE(changed_at) AS activity_date,
                                COUNT(*)::INTEGER AS review_actions,
                                COUNT(*) FILTER (
                                    WHERE new_status = 'verified'
                                )::INTEGER AS verified_actions,
                                COUNT(*) FILTER (
                                    WHERE new_status = 'rejected'
                                )::INTEGER AS rejected_actions,
                                COUNT(*) FILTER (
                                    WHERE new_status = 'under_review'
                                )::INTEGER AS review_started
                            FROM observation_review_audit
                            WHERE changed_at >= NOW() - ($1::INTEGER * INTERVAL '1 day')
                            GROUP BY DATE(changed_at)
                            ORDER BY activity_date ASC
                        `, [days]),

                        pool.query(`
                            SELECT
                                COUNT(*)::INTEGER AS total_actions,
                                COUNT(DISTINCT report_id)::INTEGER AS reports_touched,
                                COUNT(DISTINCT new_reviewed_by)::INTEGER AS reviewers
                            FROM observation_review_audit
                            WHERE changed_at >= NOW() - ($1::INTEGER * INTERVAL '1 day')
                        `, [days])
                    ]);

                const status = statusResult.rows[0];
                const totalFinalised =
                    Number(status.verified) + Number(status.rejected);

                const verificationRate = totalFinalised > 0
                    ? Number((Number(status.verified) / totalFinalised * 100).toFixed(2))
                    : 0;

                return res.json({
                    success: true,
                    periodDays: days,
                    national: {
                        ...status,
                        finalised: totalFinalised,
                        verificationRatePercent: verificationRate,
                        outstandingReview: Number(status.submitted) +
                            Number(status.under_review)
                    },
                    auditActivity: reviewResult.rows[0],
                    dailyActivity: activityResult.rows,
                    interpretation: {
                        verificationRate: 'Verified reports divided by all finalised reports.',
                        outstandingReview: 'Submitted and under-review reports awaiting a final decision.',
                        auditActivity: 'Counts recorded review-history changes, not necessarily unique reports.'
                    }
                });
            } catch (error) {
                console.error('Administrator audit analytics error:', error);

                return res.status(500).json({
                    success: false,
                    message: 'Unable to calculate administrator audit analytics.'
                });
            }
        }
    );

    // END ADMINISTRATOR AUDIT ANALYTICS


    // ADMINISTRATOR REVIEWER PERFORMANCE INTELLIGENCE
    router.get(
        '/admin/deployment-intelligence/reviewer-performance',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const days = Math.min(
                    Math.max(parseInt(req.query.days, 10) || 30, 7),
                    365
                );

                const result = await pool.query(`
                    WITH reviewer_actions AS (
                        SELECT
                            new_reviewed_by AS reviewer_id,
                            COUNT(*)::INTEGER AS total_actions,
                            COUNT(*) FILTER (
                                WHERE new_status = 'verified'
                            )::INTEGER AS verified,
                            COUNT(*) FILTER (
                                WHERE new_status = 'rejected'
                            )::INTEGER AS rejected,
                            COUNT(*) FILTER (
                                WHERE new_status = 'under_review'
                            )::INTEGER AS moved_to_review,
                            MAX(changed_at) AS last_activity
                        FROM observation_review_audit
                        WHERE changed_at >= NOW() - ($1::INTEGER * INTERVAL '1 day')
                          AND new_reviewed_by IS NOT NULL
                        GROUP BY new_reviewed_by
                    ),
                    reviewer_final_decisions AS (
                        SELECT
                            new_reviewed_by AS reviewer_id,
                            COUNT(*)::INTEGER AS final_decisions
                        FROM observation_review_audit
                        WHERE changed_at >= NOW() - ($1::INTEGER * INTERVAL '1 day')
                          AND new_reviewed_by IS NOT NULL
                          AND new_status IN ('verified', 'rejected')
                        GROUP BY new_reviewed_by
                    )
                    SELECT
                        a.reviewer_id,
                        a.total_actions,
                        a.verified,
                        a.rejected,
                        a.moved_to_review,
                        COALESCE(f.final_decisions, 0) AS final_decisions,
                        a.last_activity,
                        CASE
                            WHEN COALESCE(f.final_decisions, 0) > 0
                            THEN ROUND(
                                a.verified::NUMERIC /
                                f.final_decisions * 100, 2
                            )
                            ELSE 0
                        END AS verification_rate_percent
                    FROM reviewer_actions a
                    LEFT JOIN reviewer_final_decisions f
                        ON f.reviewer_id = a.reviewer_id
                    ORDER BY a.total_actions DESC, a.last_activity DESC
                    LIMIT 1000
                `, [days]);

                return res.json({
                    success: true,
                    periodDays: days,
                    totalReviewers: result.rows.length,
                    reviewers: result.rows,
                    notice: 'Metrics count audit-history actions. They measure recorded activity, not the correctness or quality of an administrator’s decisions.'
                });
            } catch (error) {
                console.error('Reviewer performance intelligence error:', error);

                return res.status(500).json({
                    success: false,
                    message: 'Unable to retrieve reviewer performance.'
                });
            }
        }
    );

    // END ADMINISTRATOR REVIEWER PERFORMANCE INTELLIGENCE


    // ELECTION REVIEW AUDIT CSV EXPORT
    router.get(
        '/admin/deployment-intelligence/audit-export',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const from = String(req.query.from || '').trim();
                const to = String(req.query.to || '').trim();

                const conditions = [];
                const values = [];

                if (from) {
                    if (Number.isNaN(Date.parse(from))) {
                        return res.status(400).json({
                            success: false,
                            message: 'Invalid from date.'
                        });
                    }

                    values.push(from);
                    conditions.push(
                        `changed_at >= $${values.length}::timestamptz`
                    );
                }

                if (to) {
                    if (Number.isNaN(Date.parse(to))) {
                        return res.status(400).json({
                            success: false,
                            message: 'Invalid to date.'
                        });
                    }

                    values.push(to);
                    conditions.push(
                        `changed_at <= $${values.length}::timestamptz`
                    );
                }

                if (from && to && Date.parse(from) > Date.parse(to)) {
                    return res.status(400).json({
                        success: false,
                        message: 'The from date must not be later than the to date.'
                    });
                }

                const where = conditions.length
                    ? `WHERE ${conditions.join(' AND ')}`
                    : '';

                values.push(10000);

                const result = await pool.query(`
                    SELECT
                        id,
                        report_id,
                        observation_reference,
                        action,
                        previous_status,
                        new_status,
                        previous_reviewed_by,
                        new_reviewed_by,
                        previous_review_notes,
                        new_review_notes,
                        changed_at
                    FROM observation_review_audit
                    ${where}
                    ORDER BY changed_at DESC, id DESC
                    LIMIT $${values.length}
                `, values);

                const columns = [
                    'audit_id',
                    'report_id',
                    'observation_reference',
                    'action',
                    'previous_status',
                    'new_status',
                    'previous_reviewer_id',
                    'new_reviewer_id',
                    'previous_review_notes',
                    'new_review_notes',
                    'changed_at'
                ];

                const escapeCsv = (value) => {
                    let text = value == null ? '' : String(value);

                    // Prevent spreadsheet formula execution.
                    if (/^[\s]*[=+\-@]/.test(text)) {
                        text = "'" + text;
                    }

                    return '"' + text.replace(/"/g, '""') + '"';
                };

                const rows = result.rows.map(row => [
                    row.id,
                    row.report_id,
                    row.observation_reference,
                    row.action,
                    row.previous_status,
                    row.new_status,
                    row.previous_reviewed_by,
                    row.new_reviewed_by,
                    row.previous_review_notes,
                    row.new_review_notes,
                    row.changed_at
                ]);

                const csv = [
                    columns.map(escapeCsv).join(','),
                    ...rows.map(row => row.map(escapeCsv).join(','))
                ].join('\r\n');

                res.setHeader('Content-Type', 'text/csv; charset=utf-8');
                res.setHeader(
                    'Content-Disposition',
                    'attachment; filename="naija-poll-watch-review-audit.csv"'
                );
                res.setHeader('Cache-Control', 'no-store');

                return res.status(200).send('\uFEFF' + csv);
            } catch (error) {
                console.error('Review audit export error:', error);

                return res.status(500).json({
                    success: false,
                    message: 'Unable to export review audit history.'
                });
            }
        }
    );

    // END ELECTION REVIEW AUDIT CSV EXPORT


    // CONTROLLED OBSERVATION REPORT REOPENING
    router.post(
        '/admin/deployment-intelligence/reports/:reportId/reopen',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const reportId = String(req.params.reportId || '').trim();
                const reason = String(req.body?.reason || '').trim();

                const adminId =
                    req.user?.id ??
                    req.user?.userId ??
                    req.user?.user_id ??
                    null;

                if (!reportId || reportId.length > 100) {
                    return res.status(400).json({
                        success: false,
                        message: 'A valid report ID is required.'
                    });
                }

                if (!reason || reason.length < 10 || reason.length > 5000) {
                    return res.status(400).json({
                        success: false,
                        message: 'Provide a reopening reason between 10 and 5,000 characters.'
                    });
                }

                const result = await pool.query(`
                    UPDATE polling_unit_observations
                    SET
                        status = 'under_review',
                        reviewed_by = $2,
                        reviewed_at = NOW(),
                        review_notes = CONCAT(
                            COALESCE(review_notes, ''),
                            CASE
                                WHEN COALESCE(review_notes, '') = '' THEN ''
                                ELSE E'\\n\\n'
                            END,
                            '[REOPENED] ',
                            $3
                        ),
                        updated_at = NOW()
                    WHERE id::text = $1
                      AND status IN ('verified', 'rejected')
                    RETURNING
                        id,
                        observation_reference,
                        status,
                        reviewed_by,
                        reviewed_at,
                        review_notes,
                        updated_at
                `, [reportId, adminId, reason]);

                if (!result.rows.length) {
                    const existing = await pool.query(`
                        SELECT id, status
                        FROM polling_unit_observations
                        WHERE id::text = $1
                        LIMIT 1
                    `, [reportId]);

                    if (!existing.rows.length) {
                        return res.status(404).json({
                            success: false,
                            message: 'Observation report not found.'
                        });
                    }

                    return res.status(409).json({
                        success: false,
                        message: 'Only verified or rejected reports can be reopened.',
                        currentStatus: existing.rows[0].status
                    });
                }

                return res.json({
                    success: true,
                    message: 'Report reopened for further review.',
                    report: result.rows[0]
                });
            } catch (error) {
                console.error('Report reopening error:', error);

                return res.status(500).json({
                    success: false,
                    message: 'Unable to reopen this observation report.'
                });
            }
        }
    );

    // END CONTROLLED OBSERVATION REPORT REOPENING

    app.use('/api/observers', router);
}

module.exports = registerObserverDeploymentIntelligenceRoutes;
