const express = require('express');

function registerElectionSituationRoutes(app, {
    pool,
    authenticate,
    requireAdmin,
    getUserId
}) {
    const router = express.Router();

    router.use(authenticate, requireAdmin);

    // Founder/admin escalation register backed by the existing immutable audit log.
    router.get('/escalations', async (req, res) => {
        try {
            const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
            const result = await pool.query(
                `SELECT id, admin_id, action, target_type, target_id, details, created_at
                 FROM admin_audit_log
                 WHERE action = 'incident_escalated'
                 ORDER BY created_at DESC
                 LIMIT $1`,
                [limit]
            );
            res.json({ success: true, escalations: result.rows });
        } catch (error) {
            console.error('Situation Room escalation register:', error.message);
            res.status(500).json({ success: false, message: 'Unable to load escalation history.' });
        }
    });

    router.post('/incidents/:reference/escalate', async (req, res) => {
        try {
            const reference = String(req.params.reference || '').trim().slice(0, 40);
            const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 1500) : '';
            if (!reference || !reason) {
                return res.status(400).json({ success: false, message: 'An incident reference and escalation reason are required.' });
            }
            const incident = await pool.query(
                `SELECT id, incident_reference, title, severity, status, state_code, lga_code,
                        ward_code, polling_unit_code
                 FROM election_incidents
                 WHERE incident_reference = $1`,
                [reference]
            );
            if (!incident.rowCount) {
                return res.status(404).json({ success: false, message: 'Incident not found.' });
            }
            const item = incident.rows[0];
            if (!['high', 'critical'].includes(item.severity)) {
                return res.status(400).json({ success: false, message: 'Only high or critical incidents can be escalated from this alert centre.' });
            }
            const userId = getUserId(req);
            const saved = await pool.query(
                `INSERT INTO admin_audit_log
                    (admin_id, action, target_type, target_id, details)
                 VALUES ($1, 'incident_escalated', 'election_incident', $2, $3::jsonb)
                 RETURNING id, created_at`,
                [String(userId), String(item.id), JSON.stringify({
                    incidentReference: item.incident_reference,
                    title: item.title,
                    severity: item.severity,
                    status: item.status,
                    stateCode: item.state_code,
                    lgaCode: item.lga_code,
                    wardCode: item.ward_code,
                    pollingUnitCode: item.polling_unit_code,
                    reason
                })]
            );
            res.status(201).json({
                success: true,
                message: 'Escalation recorded in the administrative audit register.',
                escalation: saved.rows[0]
            });
        } catch (error) {
            console.error('Situation Room incident escalation:', error.message);
            res.status(500).json({ success: false, message: 'Unable to record incident escalation.' });
        }
    });

    // NATIONAL SUMMARY
    router.get('/summary', async (req, res) => {
        try {
            const [incidents, observations, incidentTypes, observationTypes] =
                await Promise.all([
                    pool.query(`
                        SELECT
                            COUNT(*)::int AS total,
                            COUNT(*) FILTER (WHERE status='submitted')::int AS submitted,
                            COUNT(*) FILTER (WHERE status='under_review')::int AS under_review,
                            COUNT(*) FILTER (WHERE status='verified')::int AS verified,
                            COUNT(*) FILTER (WHERE status='resolved')::int AS resolved,
                            COUNT(*) FILTER (WHERE severity='critical')::int AS critical,
                            COUNT(*) FILTER (WHERE severity='high')::int AS high
                        FROM election_incidents
                    `),
                    pool.query(`
                        SELECT
                            COUNT(*)::int AS total,
                            COUNT(*) FILTER (WHERE status='submitted')::int AS submitted,
                            COUNT(*) FILTER (WHERE status='under_review')::int AS under_review,
                            COUNT(*) FILTER (WHERE status='verified')::int AS verified,
                            COUNT(*) FILTER (WHERE status='rejected')::int AS rejected
                        FROM polling_unit_observations
                    `),
                    pool.query(`
                        SELECT incident_type AS type, COUNT(*)::int AS total
                        FROM election_incidents
                        GROUP BY incident_type
                        ORDER BY total DESC
                    `),
                    pool.query(`
                        SELECT observation_type AS type, COUNT(*)::int AS total
                        FROM polling_unit_observations
                        GROUP BY observation_type
                        ORDER BY total DESC
                    `)
                ]);

            res.json({
                success: true,
                incidents: incidents.rows[0],
                observations: observations.rows[0],
                incidentTypes: incidentTypes.rows,
                observationTypes: observationTypes.rows,
                combinedTotal:
                    incidents.rows[0].total + observations.rows[0].total
            });
        } catch (error) {
            console.error('Election situation summary:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to load national election summary.'
            });
        }
    });


    // NATIONAL STATE-BY-STATE INTELLIGENCE
    router.get('/states', async (req, res) => {
        try {
            const result = await pool.query(`
                WITH activity AS (
                    SELECT
                        state_code,
                        'incident' AS activity_type,
                        severity,
                        status
                    FROM election_incidents
                    WHERE state_code IS NOT NULL

                    UNION ALL

                    SELECT
                        state_code,
                        'observation' AS activity_type,
                        severity,
                        status
                    FROM polling_unit_observations
                    WHERE state_code IS NOT NULL
                )
                SELECT
                    state_code,
                    COUNT(*)::bigint AS total_reports,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'incident'
                    )::bigint AS incidents,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'observation'
                    )::bigint AS observations,
                    COUNT(*) FILTER (
                        WHERE severity IN ('high', 'critical')
                    )::bigint AS serious_reports,
                    COUNT(*) FILTER (
                        WHERE severity = 'critical'
                    )::bigint AS critical_reports,
                    COUNT(*) FILTER (
                        WHERE status IN ('submitted', 'under_review')
                    )::bigint AS awaiting_review,
                    COUNT(*) FILTER (
                        WHERE status = 'verified'
                    )::bigint AS verified
                FROM activity
                GROUP BY state_code
                ORDER BY total_reports DESC, state_code ASC
            `);

            res.json({
                success: true,
                count: result.rowCount,
                states: result.rows.map(row =>
                    Object.fromEntries(
                        Object.entries(row).map(([key, value]) => [
                            key,
                            value === null ? null :
                                key === 'state_code' ? value : Number(value)
                        ])
                    )
                )
            });
        } catch (error) {
            console.error('National state intelligence:', error);

            res.status(500).json({
                success: false,
                message: 'Unable to load state intelligence.'
            });
        }
    });

    // HIGH-PRIORITY AND CRITICAL INCIDENT ALERTS
    router.get('/critical', async (req, res) => {
        try {
            const limit = Math.min(
                Math.max(parseInt(req.query.limit, 10) || 100, 1),
                1000
            );

            const result = await pool.query(`
                SELECT
                    incident_reference,
                    incident_type,
                    title,
                    description,
                    state_code,
                    lga_code,
                    ward_code,
                    polling_unit_code,
                    severity,
                    status,
                    assigned_officer,
                    occurred_at,
                    created_at,
                    updated_at
                FROM election_incidents
                WHERE severity IN ('high', 'critical')
                  AND status NOT IN ('resolved', 'rejected')
                ORDER BY
                    CASE severity
                        WHEN 'critical' THEN 1
                        WHEN 'high' THEN 2
                        ELSE 3
                    END,
                    created_at DESC,
                    id DESC
                LIMIT $1
            `, [limit]);

            const counts = await pool.query(`
                SELECT
                    COUNT(*) FILTER (
                        WHERE severity = 'critical'
                    )::bigint AS critical,
                    COUNT(*) FILTER (
                        WHERE severity = 'high'
                    )::bigint AS high,
                    COUNT(*)::bigint AS active_serious
                FROM election_incidents
                WHERE severity IN ('high', 'critical')
                  AND status NOT IN ('resolved', 'rejected')
            `);

            res.json({
                success: true,
                summary: Object.fromEntries(
                    Object.entries(counts.rows[0]).map(
                        ([key, value]) => [key, Number(value)]
                    )
                ),
                count: result.rowCount,
                incidents: result.rows
            });
        } catch (error) {
            console.error('Critical incident alerts:', error);

            res.status(500).json({
                success: false,
                message: 'Unable to retrieve critical incident alerts.'
            });
        }
    });

    // LOCATION-BY-LOCATION SITUATION
    router.get('/locations', async (req, res) => {
        try {
            const stateCode = req.query.stateCode || null;
            const lgaCode = req.query.lgaCode || null;
            const wardCode = req.query.wardCode || null;
            const pollingUnitCode = req.query.pollingUnitCode || null;

            const limit = Math.min(
                Math.max(parseInt(req.query.limit, 10) || 1000, 1),
                1000
            );

            const offset = Math.max(
                parseInt(req.query.offset, 10) || 0,
                0
            );

            const result = await pool.query(`
                WITH activity AS (
                    SELECT
                        state_code,
                        lga_code,
                        ward_code,
                        polling_unit_code,
                        'incident' AS activity_type,
                        severity,
                        status
                    FROM election_incidents
                    WHERE ($1::text IS NULL OR state_code = $1)
                      AND ($2::text IS NULL OR lga_code = $2)
                      AND ($3::text IS NULL OR ward_code = $3)
                      AND ($4::text IS NULL OR polling_unit_code = $4)

                    UNION ALL

                    SELECT
                        state_code,
                        lga_code,
                        ward_code,
                        polling_unit_code,
                        'observation' AS activity_type,
                        severity,
                        status
                    FROM polling_unit_observations
                    WHERE ($1::text IS NULL OR state_code = $1)
                      AND ($2::text IS NULL OR lga_code = $2)
                      AND ($3::text IS NULL OR ward_code = $3)
                      AND ($4::text IS NULL OR polling_unit_code = $4)
                ),
                location_summary AS (
                    SELECT
                        state_code,
                        lga_code,
                        ward_code,
                        polling_unit_code,
                        COUNT(*)::bigint AS total_reports,

                        COUNT(*) FILTER (
                            WHERE activity_type = 'incident'
                        )::bigint AS incidents,

                        COUNT(*) FILTER (
                            WHERE activity_type = 'observation'
                        )::bigint AS observations,

                        COUNT(*) FILTER (
                            WHERE severity IN ('high', 'critical')
                        )::bigint AS serious_reports,

                        COUNT(*) FILTER (
                            WHERE severity = 'critical'
                        )::bigint AS critical_reports,

                        COUNT(*) FILTER (
                            WHERE status IN ('submitted', 'under_review')
                        )::bigint AS awaiting_review,

                        COUNT(*) FILTER (
                            WHERE status = 'verified'
                        )::bigint AS verified

                    FROM activity
                    GROUP BY
                        state_code,
                        lga_code,
                        ward_code,
                        polling_unit_code
                )
                SELECT
                    *,
                    COUNT(*) OVER() AS total_locations
                FROM location_summary
                ORDER BY
                    total_reports DESC,
                    state_code ASC NULLS LAST,
                    lga_code ASC NULLS LAST,
                    ward_code ASC NULLS LAST,
                    polling_unit_code ASC NULLS LAST
                LIMIT $5 OFFSET $6
            `, [stateCode, lgaCode, wardCode, pollingUnitCode, limit, offset]);

            const total = result.rows.length
                ? Number(result.rows[0].total_locations)
                : 0;

            const locations = result.rows.map(row => {
                const { total_locations, ...location } = row;

                for (const key of [
                    'total_reports',
                    'incidents',
                    'observations',
                    'serious_reports',
                    'critical_reports',
                    'awaiting_review',
                    'verified'
                ]) {
                    location[key] = Number(location[key] || 0);
                }

                return location;
            });

            const pages = Math.ceil(total / limit);

            res.json({
                success: true,
                count: locations.length,
                total,
                limit,
                offset,
                pages,
                pagination: {
                    total,
                    limit,
                    offset,
                    pages,
                    currentPage: Math.floor(offset / limit) + 1,
                    hasMore: offset + locations.length < total
                },
                filters: {
                    stateCode,
                    lgaCode,
                    wardCode,
                    pollingUnitCode
                },
                locations
            });

        } catch (error) {
            console.error('Election situation locations:', error);

            res.status(500).json({
                success: false,
                message: 'Unable to load location statistics.'
            });
        }
    });


    // NATIONAL INTELLIGENCE LEADERBOARD
    router.get('/leaderboard', async (req, res) => {
        try {
            const activity = `
                WITH activity AS (
                    SELECT
                        state_code,
                        lga_code,
                        ward_code,
                        polling_unit_code,
                        'incident' AS activity_type,
                        severity,
                        status
                    FROM election_incidents

                    UNION ALL

                    SELECT
                        state_code,
                        lga_code,
                        ward_code,
                        polling_unit_code,
                        'observation' AS activity_type,
                        severity,
                        status
                    FROM polling_unit_observations
                )
            `;

            const stateQuery = activity + `
                SELECT
                    state_code,
                    COUNT(*)::bigint AS total_reports,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'incident'
                    )::bigint AS incidents,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'observation'
                    )::bigint AS observations,
                    COUNT(*) FILTER (
                        WHERE severity IN ('high', 'critical')
                    )::bigint AS serious_reports,
                    COUNT(*) FILTER (
                        WHERE severity = 'critical'
                    )::bigint AS critical_reports,
                    COUNT(*) FILTER (
                        WHERE status IN ('submitted', 'under_review')
                    )::bigint AS awaiting_review,
                    COUNT(*) FILTER (
                        WHERE status = 'verified'
                    )::bigint AS verified
                FROM activity
                WHERE state_code IS NOT NULL
                GROUP BY state_code
                ORDER BY total_reports DESC, state_code ASC
                LIMIT 36
            `;

            const lgaQuery = activity + `
                SELECT
                    state_code,
                    lga_code,
                    COUNT(*)::bigint AS total_reports,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'incident'
                    )::bigint AS incidents,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'observation'
                    )::bigint AS observations,
                    COUNT(*) FILTER (
                        WHERE severity IN ('high', 'critical')
                    )::bigint AS serious_reports,
                    COUNT(*) FILTER (
                        WHERE severity = 'critical'
                    )::bigint AS critical_reports,
                    COUNT(*) FILTER (
                        WHERE status IN ('submitted', 'under_review')
                    )::bigint AS awaiting_review,
                    COUNT(*) FILTER (
                        WHERE status = 'verified'
                    )::bigint AS verified
                FROM activity
                WHERE state_code IS NOT NULL
                  AND lga_code IS NOT NULL
                GROUP BY state_code, lga_code
                ORDER BY incidents DESC, total_reports DESC
                LIMIT 20
            `;

            const wardQuery = activity + `
                SELECT
                    state_code,
                    lga_code,
                    ward_code,
                    COUNT(*)::bigint AS total_reports,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'incident'
                    )::bigint AS incidents,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'observation'
                    )::bigint AS observations,
                    COUNT(*) FILTER (
                        WHERE severity IN ('high', 'critical')
                    )::bigint AS serious_reports,
                    COUNT(*) FILTER (
                        WHERE severity = 'critical'
                    )::bigint AS critical_reports,
                    COUNT(*) FILTER (
                        WHERE status IN ('submitted', 'under_review')
                    )::bigint AS awaiting_review,
                    COUNT(*) FILTER (
                        WHERE status = 'verified'
                    )::bigint AS verified
                FROM activity
                WHERE state_code IS NOT NULL
                  AND lga_code IS NOT NULL
                  AND ward_code IS NOT NULL
                GROUP BY state_code, lga_code, ward_code
                ORDER BY incidents DESC, total_reports DESC
                LIMIT 20
            `;

            const statisticsQuery = activity + `
                SELECT
                    COUNT(*)::bigint AS total_reports,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'incident'
                    )::bigint AS incidents,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'observation'
                    )::bigint AS observations,
                    COUNT(*) FILTER (
                        WHERE severity = 'critical'
                    )::bigint AS critical,
                    COUNT(*) FILTER (
                        WHERE severity = 'high'
                    )::bigint AS high,
                    COUNT(*) FILTER (
                        WHERE severity = 'medium'
                    )::bigint AS medium,
                    COUNT(*) FILTER (
                        WHERE severity = 'low'
                    )::bigint AS low,
                    COUNT(*) FILTER (
                        WHERE severity IN ('high', 'critical')
                    )::bigint AS serious,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'incident'
                          AND status NOT IN ('resolved', 'rejected')
                    )::bigint AS active_incidents,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'incident'
                          AND status = 'resolved'
                    )::bigint AS resolved_incidents,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'incident'
                          AND status = 'rejected'
                    )::bigint AS rejected_incidents,
                    COUNT(*) FILTER (
                        WHERE status = 'verified'
                    )::bigint AS verified,
                    COUNT(*) FILTER (
                        WHERE status IN ('submitted', 'under_review')
                    )::bigint AS awaiting_review
                FROM activity
            `;

            const hotspotQuery = `
                SELECT
                    state_code,
                    lga_code,
                    ward_code,
                    polling_unit_code,
                    severity,
                    COUNT(*)::bigint AS total_reports
                FROM election_incidents
                WHERE severity IN ('high', 'critical')
                  AND status NOT IN ('resolved', 'rejected')
                GROUP BY
                    state_code,
                    lga_code,
                    ward_code,
                    polling_unit_code,
                    severity
                ORDER BY
                    CASE severity
                        WHEN 'critical' THEN 1
                        WHEN 'high' THEN 2
                        ELSE 3
                    END,
                    total_reports DESC
                LIMIT 20
            `;

            const [
                states,
                lgas,
                wards,
                statistics,
                hotspots
            ] = await Promise.all([
                pool.query(stateQuery),
                pool.query(lgaQuery),
                pool.query(wardQuery),
                pool.query(statisticsQuery),
                pool.query(hotspotQuery)
            ]);

            const convertRows = rows => rows.map(row => {
                const converted = {};

                for (const [key, value] of Object.entries(row)) {
                    converted[key] = value === null
                        ? null
                        : typeof value === 'string' &&
                          /^\d+$/.test(value) &&
                          key !== 'state_code' &&
                          key !== 'lga_code' &&
                          key !== 'ward_code' &&
                          key !== 'polling_unit_code'
                            ? Number(value)
                            : value;
                }

                return converted;
            });

            const numericStatistics = Object.fromEntries(
                Object.entries(statistics.rows[0]).map(
                    ([key, value]) => [key, Number(value || 0)]
                )
            );

            res.json({
                success: true,
                generatedAt: new Date().toISOString(),

                statistics: numericStatistics,

                states: convertRows(states.rows),
                lgas: convertRows(lgas.rows),
                wards: convertRows(wards.rows),
                hotspots: convertRows(hotspots.rows),

                rankings: {
                    stateCount: states.rowCount,
                    lgaCount: lgas.rowCount,
                    wardCount: wards.rowCount,
                    hotspotCount: hotspots.rowCount
                }
            });

        } catch (error) {
            console.error('National intelligence leaderboard:', error);

            res.status(500).json({
                success: false,
                message: 'Unable to generate national intelligence rankings.'
            });
        }
    });

    // GPS MAP FEED — only records with valid submitted coordinates are pinned.
    // This feed keeps incident and observer GPS reports distinct from official PU coordinates.
    router.get('/map-points', async (req, res) => {
        try {
            const requestedStatus = typeof req.query.status === 'string'
                ? req.query.status.trim()
                : '';
            const allowedStatuses = ['submitted', 'under_review', 'verified', 'rejected', 'resolved', 'present', 'late', 'absent', 'checked_out'];
            if (requestedStatus && !allowedStatuses.includes(requestedStatus)) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid map status filter.'
                });
            }

            const limit = Math.min(
                Math.max(parseInt(req.query.limit, 10) || 1500, 1),
                2000
            );

            const result = await pool.query(`
                SELECT *
                FROM (
                    SELECT
                        'incident'::text AS record_type,
                        incident_reference AS reference,
                        incident_type AS category,
                        title,
                        state_code,
                        lga_code,
                        ward_code,
                        polling_unit_code,
                        latitude::double precision AS latitude,
                        longitude::double precision AS longitude,
                        severity,
                        status,
                        occurred_at AS recorded_at,
                        created_at
                    FROM election_incidents
                    WHERE latitude IS NOT NULL
                      AND longitude IS NOT NULL
                      AND latitude BETWEEN -90 AND 90
                      AND longitude BETWEEN -180 AND 180
                      AND ($1::text IS NULL OR status = $1)

                    UNION ALL

                    SELECT
                        'observation'::text AS record_type,
                        observation_reference AS reference,
                        observation_type AS category,
                        title,
                        state_code,
                        lga_code,
                        ward_code,
                        polling_unit_code,
                        latitude::double precision AS latitude,
                        longitude::double precision AS longitude,
                        severity,
                        status,
                        observed_at AS recorded_at,
                        created_at
                    FROM polling_unit_observations
                    WHERE latitude IS NOT NULL
                      AND longitude IS NOT NULL
                      AND latitude BETWEEN -90 AND 90
                      AND longitude BETWEEN -180 AND 180
                      AND ($1::text IS NULL OR status = $1)

                    UNION ALL

                    SELECT
                        'observer_attendance'::text AS record_type,
                        'NPW-ATT-' || attendance.id::text || '-' || gps.position AS reference,
                        gps.event_type::text AS category,
                        assignment.assignment_title AS title,
                        assignment.state_code,
                        assignment.lga_code,
                        assignment.ward_code,
                        assignment.polling_unit_code,
                        gps.latitude::double precision AS latitude,
                        gps.longitude::double precision AS longitude,
                        'low'::text AS severity,
                        attendance.attendance_status::text AS status,
                        gps.event_at AS recorded_at,
                        attendance.created_at
                    FROM observer_attendance attendance
                    JOIN observer_assignments assignment
                      ON assignment.id = attendance.assignment_id
                    CROSS JOIN LATERAL (
                        VALUES
                            ('check_in', attendance.check_in_latitude, attendance.check_in_longitude, attendance.check_in_at, 1),
                            ('check_out', attendance.check_out_latitude, attendance.check_out_longitude, attendance.check_out_at, 2)
                    ) AS gps(event_type, latitude, longitude, event_at, position)
                    WHERE gps.latitude IS NOT NULL
                      AND gps.longitude IS NOT NULL
                      AND gps.latitude BETWEEN -90 AND 90
                      AND gps.longitude BETWEEN -180 AND 180
                      AND gps.event_at IS NOT NULL
                      AND ($1::text IS NULL OR attendance.attendance_status = $1)
                ) gps_records
                ORDER BY created_at DESC
                LIMIT $2
            `, [requestedStatus || null, limit]);

            return res.json({
                success: true,
                generatedAt: new Date().toISOString(),
                count: result.rowCount,
                limit,
                points: result.rows
            });
        } catch (error) {
            console.error('National GPS map feed:', error);
            return res.status(500).json({
                success: false,
                message: 'Unable to load GPS-backed election records.'
            });
        }
    });

    // DAILY REPORTING TRENDS
    router.get('/trends', async (req, res) => {
        try {
            const days = Math.min(
                Math.max(parseInt(req.query.days, 10) || 30, 1),
                365
            );

            const result = await pool.query(`
                WITH activity AS (
                    SELECT
                        DATE(created_at) AS report_date,
                        'incident' AS activity_type
                    FROM election_incidents
                    WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')

                    UNION ALL

                    SELECT
                        DATE(created_at) AS report_date,
                        'observation' AS activity_type
                    FROM polling_unit_observations
                    WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')
                )
                SELECT
                    report_date,
                    COUNT(*)::int AS total,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'incident'
                    )::int AS incidents,
                    COUNT(*) FILTER (
                        WHERE activity_type = 'observation'
                    )::int AS observations
                FROM activity
                GROUP BY report_date
                ORDER BY report_date ASC
            `, [days]);

            res.json({
                success: true,
                days,
                trends: result.rows
            });
        } catch (error) {
            console.error('Election situation trends:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to load reporting trends.'
            });
        }
    });

    app.use('/api/admin/election-situation', router);
}

module.exports = registerElectionSituationRoutes;
