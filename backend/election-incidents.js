const crypto = require('crypto');
const geo = require('nigeria-inec-geo');

const INCIDENT_TYPES = [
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
];

const SEVERITIES = ['low', 'medium', 'high', 'critical'];

const STATUSES = [
    'submitted',
    'under_review',
    'verified',
    'rejected',
    'resolved'
];

function createReference() {
    return `NPW-INC-${new Date().getFullYear()}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

function cleanText(value, maxLength) {
    if (typeof value !== 'string') return '';
    return value.trim().slice(0, maxLength);
}

function validDate(value) {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

function registerElectionIncidentRoutes(app, {
    pool,
    authenticate,
    getUserId,
    requireAdmin
}) {
    // Backward-compatible endpoints for older cached report pages.
    app.post('/api/election-reports', authenticate, (req, res, next) => {
        const legacyTypes = {
            'vote_buying': 'vote_buying',
            'voter_intimidation': 'voter_intimidation',
            'violence': 'violence',
            'ballot_irregularity': 'electoral_malpractice',
            'accreditation_issue': 'electoral_malpractice',
            'polling_delay': 'polling_unit_disruption',
            'result_irregularity': 'result_manipulation',
            'other': 'other'
        };
        req.body = {
            ...req.body,
            incidentType: legacyTypes[req.body.incidentType || req.body.category] || req.body.incidentType || 'other',
            title: req.body.title || (cleanText(req.body.election_type, 80) + ' - ' + cleanText(req.body.category, 80)),
            occurredAt: req.body.occurredAt || req.body.election_date,
            stateCode: req.body.stateCode || req.body.state,
            lgaCode: req.body.lgaCode || req.body.lga,
            wardCode: req.body.wardCode || req.body.ward,
            pollingUnitCode: req.body.pollingUnitCode || req.body.polling_unit,
            evidence: req.body.evidence || (req.body.evidence_url ? [{
                filename: 'Evidence link', mimeType: 'text/uri-list',
                url: req.body.evidence_url, description: 'Submitted evidence link'
            }] : [])
        };
        req.url = '/api/incidents';
        next();
    });

    app.get('/api/election-reports/mine', authenticate, (req, res, next) => {
        req.url = '/api/incidents/my-reports';
        next();
    });

    // Submit a new election incident (supports duplicate-safe offline sync).
    app.post('/api/incidents', authenticate, async (req, res, next) => {
        try {
            const userId = getUserId(req);

            if (!userId) {
                return res.status(401).json({
                    success: false,
                    message: 'Authentication required.'
                });
            }

            const clientReportId = cleanText(req.body.clientReportId, 36);

            if (clientReportId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientReportId)) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid client report ID.'
                });
            }

            const incidentType = cleanText(req.body.incidentType, 60);
            const title = cleanText(req.body.title, 200);
            const description = cleanText(req.body.description, 10000);
            const occurredAt = validDate(req.body.occurredAt);
            const severity = req.body.severity || 'medium';

            if (!INCIDENT_TYPES.includes(incidentType)) {
                return res.status(400).json({
                    success: false,
                    message: 'Select a valid incident type.'
                });
            }

            if (!title || !description || !occurredAt) {
                return res.status(400).json({
                    success: false,
                    message: 'Title, description and a valid incident date are required.'
                });
            }

            if (!SEVERITIES.includes(severity)) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid incident severity.'
                });
            }

            const latitude = req.body.latitude;
            const longitude = req.body.longitude;
            const hasLatitude = latitude !== undefined && latitude !== null && latitude !== '';
            const hasLongitude = longitude !== undefined && longitude !== null && longitude !== '';

            if (hasLatitude !== hasLongitude) {
                return res.status(400).json({
                    success: false,
                    message: 'Latitude and longitude must be supplied together.'
                });
            }

            let lat = null;
            let lng = null;

            if (hasLatitude && hasLongitude) {
                lat = Number(latitude);
                lng = Number(longitude);

                if (
                    !Number.isFinite(lat) ||
                    !Number.isFinite(lng) ||
                    lat < -90 || lat > 90 ||
                    lng < -180 || lng > 180
                ) {
                    return res.status(400).json({
                        success: false,
                        message: 'Invalid GPS coordinates.'
                    });
                }
            }

            let evidence = req.body.evidence || [];

            if (!Array.isArray(evidence) || evidence.length > 10) {
                return res.status(400).json({
                    success: false,
                    message: 'Evidence must be an array containing no more than 10 items.'
                });
            }

            evidence = evidence.map(item => {
                if (!item || typeof item !== 'object' || Array.isArray(item)) {
                    throw new Error('Each evidence item must be an object.');
                }

                return {
                    filename: cleanText(item.filename, 255),
                    mimeType: cleanText(item.mimeType, 100),
                    url: cleanText(item.url, 1000),
                    description: cleanText(item.description, 500)
                };
            });

            const location = {
                stateCode: cleanText(req.body.stateCode, 50),
                lgaCode: cleanText(req.body.lgaCode, 50),
                wardCode: cleanText(req.body.wardCode, 50),
                pollingUnitCode: cleanText(req.body.pollingUnitCode, 100)
            };
            const selectedLocationCount = Object.values(location).filter(Boolean).length;

            if (selectedLocationCount > 0 && selectedLocationCount < 4) {
                return res.status(400).json({
                    success: false,
                    message: 'Provide the complete State, LGA, Ward and Polling Unit, or submit without an electoral hierarchy.'
                });
            }

            if (selectedLocationCount === 4) {
                const state = geo.states().find(item => item.code === location.stateCode);
                if (!state) {
                    return res.status(400).json({ success: false, message: 'The selected state is invalid.' });
                }

                const lga = geo.lgas({ state: state.name }).find(item => item.code === location.lgaCode);
                if (!lga) {
                    return res.status(400).json({ success: false, message: 'The selected LGA does not belong to this state.' });
                }

                const ward = geo.wards({ state: state.name, lga: lga.name })
                    .find(item => item.code === location.wardCode);
                if (!ward) {
                    return res.status(400).json({ success: false, message: 'The selected Ward does not belong to this LGA.' });
                }

                const pollingUnit = geo.pollingUnits({
                    state: state.name,
                    lga: lga.name,
                    ward: ward.name
                }).find(item => item.code === location.pollingUnitCode);
                if (!pollingUnit) {
                    return res.status(400).json({ success: false, message: 'The selected Polling Unit does not belong to this Ward.' });
                }
            }

            const reference = createReference();

            const result = await pool.query(
                `INSERT INTO election_incidents (
                    incident_reference,
                    reporter_user_id,
                    incident_type,
                    title,
                    description,
                    state_code,
                    lga_code,
                    ward_code,
                    polling_unit_code,
                    latitude,
                    longitude,
                    occurred_at,
                    evidence,
                    severity,
                    client_report_id
                )
                VALUES (
                    $1, $2, $3, $4, $5,
                    $6, $7, $8, $9, $10,
                    $11, $12, $13::jsonb, $14, $15
                )
                ON CONFLICT (reporter_user_id, client_report_id)
                WHERE client_report_id IS NOT NULL
                DO NOTHING
                RETURNING *`,
                [
                    reference,
                    String(userId),
                    incidentType,
                    title,
                    description,
                    cleanText(req.body.stateCode, 50) || null,
                    cleanText(req.body.lgaCode, 50) || null,
                    cleanText(req.body.wardCode, 50) || null,
                    cleanText(req.body.pollingUnitCode, 100) || null,
                    lat,
                    lng,
                    occurredAt,
                    JSON.stringify(evidence),
                    severity,
                    clientReportId || null
                ]
            );

            let incident = result.rows[0];
            const alreadyReceived = !incident && Boolean(clientReportId);

            if (alreadyReceived) {
                const existing = await pool.query(
                    `SELECT *
                     FROM election_incidents
                     WHERE reporter_user_id = $1
                       AND client_report_id = $2`,
                    [String(userId), clientReportId]
                );

                incident = existing.rows[0];
            }

            if (!incident) {
                throw new Error('Could not retrieve the saved incident report.');
            }

            return res.status(alreadyReceived ? 200 : 201).json({
                success: true,
                message: alreadyReceived
                    ? 'This incident report was already received.'
                    : 'Election incident report submitted successfully.',
                incident
            });

        } catch (error) {
            console.error('Incident submission failed:', error.message);

            return res.status(500).json({
                success: false,
                message: 'Could not submit the incident report.'
            });
        }
    });

    // Retrieve reports submitted by the authenticated member.
    app.get('/api/incidents/my-reports', authenticate, async (req, res) => {
        try {
            const userId = getUserId(req);

            const result = await pool.query(
                `SELECT *
                 FROM election_incidents
                 WHERE reporter_user_id = $1
                 ORDER BY created_at DESC`,
                [String(userId)]
            );

            return res.json({
                success: true,
                count: result.rowCount,
                incidents: result.rows
            });

        } catch (error) {
            console.error('Member incident reports failed:', error.message);

            return res.status(500).json({
                success: false,
                message: 'Could not retrieve your incident reports.'
            });
        }
    });

    // Administrator incident listing with filters and accurate totals.
    app.get('/api/incidents', authenticate, requireAdmin, async (req, res) => {
        try {
            const conditions = [];
            const values = [];

            const filters = [
                ['status', STATUSES, 'status'],
                ['type', INCIDENT_TYPES, 'incident_type'],
                ['severity', SEVERITIES, 'severity']
            ];

            for (const [parameter, allowed, column] of filters) {
                const value = cleanText(req.query[parameter], 60);
                if (!value) continue;

                if (!allowed.includes(value)) {
                    return res.status(400).json({
                        success: false,
                        message: `Invalid ${parameter} filter.`
                    });
                }

                values.push(value);
                conditions.push(`${column} = $${values.length}`);
            }

            const locationFilters = [
                ['stateCode', 'state_code', 20],
                ['lgaCode', 'lga_code', 30],
                ['wardCode', 'ward_code', 40],
                ['pollingUnitCode', 'polling_unit_code', 60]
            ];

            for (const [parameter, column, maxLength] of locationFilters) {
                const value = cleanText(req.query[parameter], maxLength);
                if (!value) continue;

                values.push(value);
                conditions.push(`${column} = $${values.length}`);
            }

            const since = req.query.since ? new Date(req.query.since) : null;
            if (req.query.since && (!since || Number.isNaN(since.getTime()))) {
                return res.status(400).json({ success: false, message: 'Invalid since date.' });
            }
            if (since) {
                values.push(since.toISOString());
                conditions.push(`created_at >= ${values.length}::timestamptz`);
            }

            const limit = Math.min(
                Math.max(parseInt(req.query.limit, 10) || 50, 1),
                1000
            );
            const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
            const where = conditions.length
                ? `WHERE ${conditions.join(' AND ')}`
                : '';

            const countResult = await pool.query(
                `SELECT COUNT(*)::bigint AS total
                 FROM election_incidents ${where}`,
                values
            );

            const total = Number(countResult.rows[0].total);
            const dataValues = [...values, limit, offset];

            const result = await pool.query(
                `SELECT *
                 FROM election_incidents ${where}
                 ORDER BY created_at DESC, id DESC
                 LIMIT $${dataValues.length - 1}
                 OFFSET $${dataValues.length}`,
                dataValues
            );

            return res.json({
                success: true,
                count: result.rowCount,
                total,
                incidents: result.rows,
                pagination: {
                    limit,
                    offset,
                    total,
                    pages: Math.ceil(total / limit),
                    hasMore: offset + result.rowCount < total
                }
            });
        } catch (error) {
            console.error('Administrator incident listing failed:', error.message);
            return res.status(500).json({
                success: false,
                message: 'Could not retrieve incident reports.'
            });
        }
    });

    // Retrieve one report. Members can only view their own reports;
    // administrators can view all reports.
    app.get('/api/incidents/:reference', authenticate, async (req, res) => {
        try {
            const userId = getUserId(req);

            const result = await pool.query(
                `SELECT i.*,
                    EXISTS (
                        SELECT 1 FROM admin_roles ar
                        WHERE ar.user_id = $2
                    ) AS is_admin
                 FROM election_incidents i
                 WHERE i.incident_reference = $1`,
                [req.params.reference, String(userId)]
            );

            if (!result.rowCount) {
                return res.status(404).json({
                    success: false,
                    message: 'Incident report not found.'
                });
            }

            const incident = result.rows[0];

            if (
                String(incident.reporter_user_id) !== String(userId) &&
                !incident.is_admin
            ) {
                return res.status(403).json({
                    success: false,
                    message: 'You are not authorized to view this report.'
                });
            }

            const updates = await pool.query(
                `SELECT id, updated_by, previous_status, new_status,
                        update_message, created_at
                 FROM election_incident_updates
                 WHERE incident_id = $1
                 ORDER BY created_at ASC`,
                [incident.id]
            );

            delete incident.is_admin;

            return res.json({
                success: true,
                incident,
                updates: updates.rows
            });

        } catch (error) {
            console.error('Incident detail retrieval failed:', error.message);

            return res.status(500).json({
                success: false,
                message: 'Could not retrieve incident details.'
            });
        }
    });

    // Administrator changes an incident's status.
    app.patch(
        '/api/incidents/:reference/status',
        authenticate,
        requireAdmin,
        async (req, res) => {
            const client = await pool.connect();

            try {
                const userId = getUserId(req);
                const newStatus = cleanText(req.body.status, 30);
                const message = cleanText(req.body.message, 2000);

                if (!STATUSES.includes(newStatus)) {
                    return res.status(400).json({
                        success: false,
                        message: 'Invalid incident status.'
                    });
                }

                await client.query('BEGIN');

                const current = await client.query(
                    `SELECT *
                     FROM election_incidents
                     WHERE incident_reference = $1
                     FOR UPDATE`,
                    [req.params.reference]
                );

                if (!current.rowCount) {
                    await client.query('ROLLBACK');

                    return res.status(404).json({
                        success: false,
                        message: 'Incident report not found.'
                    });
                }

                const incident = current.rows[0];
                const previousStatus = incident.status;

                if (previousStatus === newStatus) {
                    await client.query('ROLLBACK');

                    return res.status(400).json({
                        success: false,
                        message: 'The incident already has this status.'
                    });
                }

                const updated = await client.query(
                    `UPDATE election_incidents
                     SET status = $1,
                         verified_by = CASE
                             WHEN $1 = 'verified' THEN $2
                             ELSE verified_by
                         END,
                         verified_at = CASE
                             WHEN $1 = 'verified' THEN NOW()
                             ELSE verified_at
                         END,
                         resolution_notes = CASE
                             WHEN $1 IN ('resolved', 'rejected') AND $3 <> ''
                             THEN $3
                             ELSE resolution_notes
                         END,
                         updated_at = NOW()
                     WHERE id = $4
                     RETURNING *`,
                    [newStatus, String(userId), message, incident.id]
                );

                await client.query(
                    `INSERT INTO election_incident_updates (
                        incident_id,
                        updated_by,
                        previous_status,
                        new_status,
                        update_message
                    )
                    VALUES ($1, $2, $3, $4, $5)`,
                    [
                        incident.id,
                        String(userId),
                        previousStatus,
                        newStatus,
                        message || `Incident status changed from ${previousStatus} to ${newStatus}.`
                    ]
                );

                await client.query(
                `INSERT INTO admin_audit_log
                    (admin_id, action, target_type, target_id, details)
                 VALUES ($1, $2, $3, $4, $5::jsonb)`,
                [
                    String(userId),
                    'incident_status_updated',
                    'election_incident',
                    String(incident.id),
                    JSON.stringify({
                        incidentReference: req.params.reference,
                        previousStatus,
                        newStatus,
                        message: message || null
                    })
                ]
            );

            await client.query('COMMIT');

                return res.json({
                    success: true,
                    message: 'Incident status updated successfully.',
                    incident: updated.rows[0]
                });

            } catch (error) {
                await client.query('ROLLBACK').catch(() => {});

                console.error('Incident status update failed:', error.message);

                return res.status(500).json({
                    success: false,
                    message: 'Could not update incident status.'
                });

            } finally {
                client.release();
            }
        }
    );


    // INCIDENT_OFFICER_ASSIGNMENT_ROUTE
    // Administrator assigns, reassigns or unassigns an incident officer.
    app.patch(
        '/api/incidents/:reference/assignment',
        authenticate,
        requireAdmin,
        async (req, res) => {
            let client;

            try {
                const userId = getUserId(req);
                const rawOfficer = req.body.assignedOfficer;

                if (
                    rawOfficer !== null &&
                    rawOfficer !== undefined &&
                    typeof rawOfficer !== 'string'
                ) {
                    return res.status(400).json({
                        success: false,
                        message: 'Assigned officer must be a user ID or null.'
                    });
                }

                const assignedOfficer =
                    typeof rawOfficer === 'string'
                        ? cleanText(rawOfficer, 200)
                        : null;

                client = await pool.connect();
                await client.query('BEGIN');

                const current = await client.query(
                    `SELECT id, incident_reference, status, assigned_officer
                     FROM election_incidents
                     WHERE incident_reference = $1
                     FOR UPDATE`,
                    [req.params.reference]
                );

                if (!current.rowCount) {
                    await client.query('ROLLBACK');

                    return res.status(404).json({
                        success: false,
                        message: 'Incident report not found.'
                    });
                }

                const incident = current.rows[0];
                const previousOfficer = incident.assigned_officer;

                if (previousOfficer === assignedOfficer) {
                    await client.query('ROLLBACK');

                    return res.status(400).json({
                        success: false,
                        message: 'This officer is already assigned.'
                    });
                }

                const updated = await client.query(
                    `UPDATE election_incidents
                     SET assigned_officer = $1,
                         updated_at = NOW()
                     WHERE id = $2
                     RETURNING *`,
                    [assignedOfficer, incident.id]
                );

                const actionMessage = assignedOfficer
                    ? `Officer assignment changed from ${previousOfficer || 'unassigned'} to ${assignedOfficer}.`
                    : `Officer ${previousOfficer} was unassigned.`;

                await client.query(
                    `INSERT INTO election_incident_updates
                        (incident_id, updated_by, previous_status,
                         new_status, update_message)
                     VALUES ($1, $2, $3, $3, $4)`,
                    [
                        incident.id,
                        String(userId),
                        incident.status,
                        actionMessage
                    ]
                );

                await client.query(
                    `INSERT INTO admin_audit_log
                        (admin_id, action, target_type, target_id, details)
                     VALUES ($1, $2, $3, $4, $5::jsonb)`,
                    [
                        String(userId),
                        'incident_officer_assigned',
                        'election_incident',
                        String(incident.id),
                        JSON.stringify({
                            incidentReference: req.params.reference,
                            previousOfficer,
                            assignedOfficer
                        })
                    ]
                );

                await client.query('COMMIT');

                return res.json({
                    success: true,
                    message: assignedOfficer
                        ? 'Incident officer assigned successfully.'
                        : 'Incident officer unassigned successfully.',
                    incident: updated.rows[0]
                });
            } catch (error) {
                if (client) {
                    await client.query('ROLLBACK').catch(() => {});
                }

                console.error(
                    'Incident officer assignment failed:',
                    error.message
                );

                return res.status(500).json({
                    success: false,
                    message: 'Could not update incident officer assignment.'
                });
            } finally {
                if (client) client.release();
            }
        }
    );


    // INCIDENT_OFFICER_WORKLOAD_ROUTE
    // Administrator overview of incident assignments and officer workloads.
    app.get(
        '/api/incidents/admin/workload',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const summaryResult = await pool.query(`
                    SELECT
                        COUNT(*)::bigint AS total_incidents,
                        COUNT(*) FILTER (
                            WHERE assigned_officer IS NOT NULL
                              AND BTRIM(assigned_officer) <> ''
                        )::bigint AS assigned_incidents,
                        COUNT(*) FILTER (
                            WHERE assigned_officer IS NULL
                               OR BTRIM(assigned_officer) = ''
                        )::bigint AS unassigned_incidents,
                        COUNT(*) FILTER (
                            WHERE severity = 'high'
                        )::bigint AS high_severity,
                        COUNT(*) FILTER (
                            WHERE severity = 'critical'
                        )::bigint AS critical_severity,
                        COUNT(*) FILTER (
                            WHERE status = 'submitted'
                        )::bigint AS submitted,
                        COUNT(*) FILTER (
                            WHERE status = 'under_review'
                        )::bigint AS under_review,
                        COUNT(*) FILTER (
                            WHERE status = 'verified'
                        )::bigint AS verified,
                        COUNT(*) FILTER (
                            WHERE status = 'rejected'
                        )::bigint AS rejected,
                        COUNT(*) FILTER (
                            WHERE status = 'resolved'
                        )::bigint AS resolved,

                        COUNT(assigned_at)::bigint AS assignment_tracked_count,
                        COUNT(first_response_at)::bigint AS response_tracked_count,
                        COUNT(resolved_at)::bigint AS resolution_tracked_count,

                        ROUND(AVG(
                            EXTRACT(EPOCH FROM (assigned_at - created_at)) / 60
                        )::numeric, 2) AS avg_assignment_minutes,

                        ROUND(AVG(
                            EXTRACT(EPOCH FROM (first_response_at - created_at)) / 60
                        )::numeric, 2) AS avg_first_response_minutes,

                        ROUND(AVG(
                            EXTRACT(EPOCH FROM (resolved_at - created_at)) / 60
                        )::numeric, 2) AS avg_resolution_minutes
                    FROM election_incidents
                `);

                const officersResult = await pool.query(`
                    SELECT
                        assigned_officer AS officer_id,
                        COUNT(*)::bigint AS total_assigned,
                        COUNT(*) FILTER (
                            WHERE status = 'submitted'
                        )::bigint AS submitted,
                        COUNT(*) FILTER (
                            WHERE status = 'under_review'
                        )::bigint AS under_review,
                        COUNT(*) FILTER (
                            WHERE status = 'verified'
                        )::bigint AS verified,
                        COUNT(*) FILTER (
                            WHERE status = 'rejected'
                        )::bigint AS rejected,
                        COUNT(*) FILTER (
                            WHERE status = 'resolved'
                        )::bigint AS resolved,
                        COUNT(*) FILTER (
                            WHERE severity IN ('high', 'critical')
                        )::bigint AS urgent,

                        COUNT(first_response_at)::bigint AS response_tracked_count,
                        COUNT(resolved_at)::bigint AS resolved_tracked_count,

                        ROUND(AVG(
                            EXTRACT(EPOCH FROM (assigned_at - created_at)) / 60
                        )::numeric, 2) AS avg_assignment_minutes,

                        ROUND(AVG(
                            EXTRACT(EPOCH FROM (first_response_at - created_at)) / 60
                        )::numeric, 2) AS avg_first_response_minutes,

                        ROUND(AVG(
                            EXTRACT(EPOCH FROM (resolved_at - created_at)) / 60
                        )::numeric, 2) AS avg_resolution_minutes
                    FROM election_incidents
                    WHERE assigned_officer IS NOT NULL
                      AND BTRIM(assigned_officer) <> ''
                    GROUP BY assigned_officer
                    ORDER BY COUNT(*) DESC, assigned_officer ASC
                `);

                const summary = Object.fromEntries(
                    Object.entries(summaryResult.rows[0]).map(
                        ([key, value]) => [key, Number(value)]
                    )
                );

                const officers = officersResult.rows.map(row =>
                    Object.fromEntries(
                        Object.entries(row).map(([key, value]) => [
                            key,
                            value === null ? null :
                                ['officer_id'].includes(key)
                                    ? value
                                    : Number(value)
                        ])
                    )
                );

                return res.json({
                    success: true,
                    summary,
                    officers,
                    generatedAt: new Date().toISOString()
                });
            } catch (error) {
                console.error(
                    'Incident officer workload retrieval failed:',
                    error.message
                );

                return res.status(500).json({
                    success: false,
                    message: 'Could not retrieve incident officer workload.'
                });
            }
        }
    );

    console.log('Election incident reporting routes registered.');
}

module.exports = registerElectionIncidentRoutes;
