const crypto = require('crypto');

const TYPES = [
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
];

const STATUSES = ['submitted', 'under_review', 'verified', 'rejected'];
const SEVERITIES = ['low', 'medium', 'high', 'critical'];

function reference() {
    return `NPW-OBS-${new Date().getFullYear()}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
}

function text(value, max = 500) {
    return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function registerElectionObservationRoutes(app, {
    pool,
    authenticate,
    getUserId,
    requireAdmin
}) {
    // Submit a polling-unit observation (supports duplicate-safe offline sync).
    app.post('/api/observations', authenticate, async (req, res) => {
        try {
            const userId = getUserId(req);

            if (!userId) {
                return res.status(401).json({
                    success: false,
                    message: 'Authentication required.'
                });
            }

            const clientReportId = text(req.body.clientReportId, 36);

            if (clientReportId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientReportId)) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid client report ID.'
                });
            }

            const type = text(req.body.observationType, 60);
            const title = text(req.body.title, 200);
            const description = text(req.body.description, 10000);
            const pollingUnit = text(req.body.pollingUnitCode, 100);
            const observedAt = req.body.observedAt
                ? new Date(req.body.observedAt)
                : null;

            if (!TYPES.includes(type)) {
                return res.status(400).json({
                    success: false,
                    message: 'Select a valid observation category.'
                });
            }

            if (!title || !description || !pollingUnit ||
                !observedAt || Number.isNaN(observedAt.getTime())) {
                return res.status(400).json({
                    success: false,
                    message: 'Category, title, details, polling unit and observation date are required.'
                });
            }

            const severity = req.body.severity || 'low';

            if (!SEVERITIES.includes(severity)) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid observation severity.'
                });
            }

            const latitude = req.body.latitude;
            const longitude = req.body.longitude;

            const hasGPS = latitude !== undefined && latitude !== null &&
                latitude !== '' && longitude !== undefined &&
                longitude !== null && longitude !== '';

            if (
                (latitude !== undefined && latitude !== null && latitude !== '' &&
                 (longitude === undefined || longitude === null || longitude === '')) ||
                (longitude !== undefined && longitude !== null && longitude !== '' &&
                 (latitude === undefined || latitude === null || latitude === ''))
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'GPS latitude and longitude must be supplied together.'
                });
            }

            const lat = hasGPS ? Number(latitude) : null;
            const lng = hasGPS ? Number(longitude) : null;

            if (hasGPS && (
                !Number.isFinite(lat) || !Number.isFinite(lng) ||
                lat < -90 || lat > 90 || lng < -180 || lng > 180
            )) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid GPS coordinates.'
                });
            }

            const count = value => {
                if (value === undefined || value === null || value === '') return null;
                const number = Number(value);
                if (!Number.isInteger(number) || number < 0) return NaN;
                return number;
            };

            const voterCount = count(req.body.voterCount);
            const accreditedCount = count(req.body.accreditedVoterCount);

            if (Number.isNaN(voterCount) || Number.isNaN(accreditedCount)) {
                return res.status(400).json({
                    success: false,
                    message: 'Voter counts must be non-negative whole numbers.'
                });
            }

            if (
                voterCount !== null &&
                accreditedCount !== null &&
                accreditedCount > voterCount
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Accredited voter count cannot exceed the reported voter count.'
                });
            }

            const evidence = req.body.evidence || [];

            if (!Array.isArray(evidence) || evidence.length > 10) {
                return res.status(400).json({
                    success: false,
                    message: 'Evidence metadata must contain no more than 10 items.'
                });
            }

            const safeEvidence = evidence.map(item => {
                if (!item || typeof item !== 'object' || Array.isArray(item)) {
                    throw new Error('Invalid evidence item.');
                }

                return {
                    filename: text(item.filename, 255),
                    mimeType: text(item.mimeType, 100),
                    url: text(item.url, 1000),
                    description: text(item.description, 500)
                };
            });

            const result = await pool.query(
                `INSERT INTO polling_unit_observations (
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
                    client_report_id
                )
                VALUES (
                    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
                    $11,$12,$13,$14,$15,$16::jsonb,$17
                )
                ON CONFLICT (observer_user_id, client_report_id)
                WHERE client_report_id IS NOT NULL
                DO NOTHING
                RETURNING *`,
                [
                    reference(),
                    String(userId),
                    type,
                    title,
                    description,
                    text(req.body.stateCode, 50) || null,
                    text(req.body.lgaCode, 50) || null,
                    text(req.body.wardCode, 50) || null,
                    pollingUnit,
                    observedAt,
                    lat,
                    lng,
                    voterCount,
                    accreditedCount,
                    severity,
                    JSON.stringify(safeEvidence),
                    clientReportId || null
                ]
            );

            let observation = result.rows[0];
            const alreadyReceived = !observation && Boolean(clientReportId);

            if (alreadyReceived) {
                const existing = await pool.query(
                    `SELECT *
                     FROM polling_unit_observations
                     WHERE observer_user_id = $1
                       AND client_report_id = $2`,
                    [String(userId), clientReportId]
                );

                observation = existing.rows[0];
            }

            if (!observation) {
                throw new Error('Could not retrieve the saved observation.');
            }

            return res.status(alreadyReceived ? 200 : 201).json({
                success: true,
                message: alreadyReceived
                    ? 'This observation was already received.'
                    : 'Polling-unit observation submitted successfully.',
                observation
            });

        } catch (error) {
            console.error('Observation submission failed:', error.message);

            return res.status(500).json({
                success: false,
                message: 'Could not submit polling-unit observation.'
            });
        }
    });

    // Member's own observations.
    app.get('/api/observations/my-reports', authenticate, async (req, res) => {
        try {
            const result = await pool.query(
                `SELECT *
                 FROM polling_unit_observations
                 WHERE observer_user_id = $1
                 ORDER BY created_at DESC
                 LIMIT 1000`,
                [String(getUserId(req))]
            );

            return res.json({
                success: true,
                count: result.rowCount,
                observations: result.rows
            });

        } catch (error) {
            console.error('Member observations failed:', error.message);

            return res.status(500).json({
                success: false,
                message: 'Could not retrieve observations.'
            });
        }
    });

    // Administrator observation register.
    app.get('/api/observations', authenticate, requireAdmin, async (req, res) => {
        try {
            const conditions = [];
            const values = [];

            const filters = [
                ['status', STATUSES, 'status'],
                ['type', TYPES, 'observation_type']
            ];

            for (const [key, allowed, column] of filters) {
                if (req.query[key]) {
                    if (!allowed.includes(req.query[key])) {
                        return res.status(400).json({
                            success: false,
                            message: `Invalid ${key} filter.`
                        });
                    }

                    values.push(req.query[key]);
                    conditions.push(`${column} = $${values.length}`);
                }
            }

            for (const [key, column] of [
                ['stateCode', 'state_code'],
                ['lgaCode', 'lga_code'],
                ['pollingUnitCode', 'polling_unit_code']
            ]) {
                if (req.query[key]) {
                    values.push(text(req.query[key], 100));
                    conditions.push(`${column} = $${values.length}`);
                }
            }

            const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 1000, 1), 1000);
            const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

            values.push(limit);
            const limitPosition = values.length;
            values.push(offset);
            const offsetPosition = values.length;

            const where = conditions.length
                ? `WHERE ${conditions.join(' AND ')}`
                : '';

            const result = await pool.query(
                `SELECT *
                 FROM polling_unit_observations
                 ${where}
                 ORDER BY observed_at DESC, created_at DESC
                 LIMIT $${limitPosition} OFFSET $${offsetPosition}`,
                values
            );

            return res.json({
                success: true,
                count: result.rowCount,
                observations: result.rows,
                pagination: { limit, offset }
            });

        } catch (error) {
            console.error('Admin observations failed:', error.message);

            return res.status(500).json({
                success: false,
                message: 'Could not retrieve polling-unit observations.'
            });
        }
    });

    // Member or administrator can view an observation.
    app.get('/api/observations/:reference', authenticate, async (req, res) => {
        try {
            const userId = getUserId(req);

            const result = await pool.query(
                `SELECT o.*,
                    EXISTS (
                        SELECT 1 FROM admin_roles a
                        WHERE a.user_id = $2
                    ) AS is_admin
                 FROM polling_unit_observations o
                 WHERE o.observation_reference = $1`,
                [req.params.reference, String(userId)]
            );

            if (!result.rowCount) {
                return res.status(404).json({
                    success: false,
                    message: 'Observation not found.'
                });
            }

            const observation = result.rows[0];

            if (
                String(observation.observer_user_id) !== String(userId) &&
                !observation.is_admin
            ) {
                return res.status(403).json({
                    success: false,
                    message: 'You cannot view this observation.'
                });
            }

            delete observation.is_admin;

            return res.json({
                success: true,
                observation
            });

        } catch (error) {
            console.error('Observation detail failed:', error.message);

            return res.status(500).json({
                success: false,
                message: 'Could not retrieve observation.'
            });
        }
    });

    // Administrator reviews an observation.
    app.patch(
        '/api/observations/:reference/status',
        authenticate,
        requireAdmin,
        async (req, res) => {
            try {
                const status = text(req.body.status, 30);
                const notes = text(req.body.message, 2000);

                if (!STATUSES.includes(status)) {
                    return res.status(400).json({
                        success: false,
                        message: 'Invalid observation status.'
                    });
                }

                const result = await pool.query(
                    `UPDATE polling_unit_observations
                     SET status = $1,
                         reviewed_by = $2,
                         reviewed_at = NOW(),
                         review_notes = $3,
                         updated_at = NOW()
                     WHERE observation_reference = $4
                     RETURNING *`,
                    [
                        status,
                        String(getUserId(req)),
                        notes || null,
                        req.params.reference
                    ]
                );

                if (!result.rowCount) {
                    return res.status(404).json({
                        success: false,
                        message: 'Observation not found.'
                    });
                }

                return res.json({
                    success: true,
                    message: 'Observation review saved.',
                    observation: result.rows[0]
                });

            } catch (error) {
                console.error('Observation review failed:', error.message);

                return res.status(500).json({
                    success: false,
                    message: 'Could not update observation.'
                });
            }
        }
    );

    console.log('Polling-unit observation routes registered.');
}

module.exports = registerElectionObservationRoutes;
