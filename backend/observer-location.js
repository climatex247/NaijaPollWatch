'use strict';

async function registerObserverLocationRoutes(app, { pool, authenticate, requireAdmin, getUserId }) {
    if (!pool || !authenticate || !requireAdmin || !getUserId) {
        throw new Error('Observer location routes require database and authorization.');
    }

    await pool.query(`
        CREATE TABLE IF NOT EXISTS public.observer_location_updates (
            id BIGSERIAL PRIMARY KEY,
            assignment_id BIGINT NOT NULL REFERENCES observer_assignments(id) ON DELETE CASCADE,
            observer_user_id TEXT NOT NULL,
            latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
            longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
            accuracy_meters DOUBLE PRECISION CHECK (accuracy_meters >= 0 AND accuracy_meters <= 100000),
            captured_at TIMESTAMPTZ NOT NULL,
            received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS observer_location_latest_idx
        ON public.observer_location_updates (assignment_id, observer_user_id, received_at DESC)
    `);

    app.post('/api/observer/assignments/:id/location', authenticate, async (req, res) => {
        try {
            const userId = String(getUserId(req));
            const { latitude, longitude, accuracy, capturedAt, consent } = req.body || {};
            const lat = Number(latitude);
            const lon = Number(longitude);
            const accuracyMeters = accuracy == null ? null : Number(accuracy);
            const captured = capturedAt ? new Date(capturedAt) : new Date();

            if (consent !== true) {
                return res.status(400).json({ success: false, message: 'Location sharing consent is required.' });
            }
            if (!Number.isFinite(lat) || lat < -90 || lat > 90 ||
                !Number.isFinite(lon) || lon < -180 || lon > 180 ||
                (accuracyMeters !== null && (!Number.isFinite(accuracyMeters) || accuracyMeters < 0 || accuracyMeters > 100000)) ||
                Number.isNaN(captured.getTime()) || captured.getTime() > Date.now() + 60000) {
                return res.status(400).json({ success: false, message: 'Valid GPS coordinates and capture time are required.' });
            }

            const active = await pool.query(`
                SELECT id FROM observer_assignments
                WHERE id = $1 AND observer_user_id = $2
                  AND status = 'in_progress'
                  AND (scheduled_end IS NULL OR scheduled_end >= NOW())
            `, [req.params.id, userId]);

            if (!active.rowCount) {
                return res.status(403).json({ success: false, message: 'Live GPS updates are available only during your active observer assignment.' });
            }

            const recent = await pool.query(`
                SELECT id FROM observer_location_updates
                WHERE assignment_id = $1 AND observer_user_id = $2
                  AND received_at > NOW() - INTERVAL '20 seconds'
                LIMIT 1
            `, [req.params.id, userId]);

            if (recent.rowCount) {
                return res.status(429).json({ success: false, message: 'Please wait before sending another location update.' });
            }

            await pool.query(`
                INSERT INTO observer_location_updates
                    (assignment_id, observer_user_id, latitude, longitude, accuracy_meters, captured_at)
                VALUES ($1, $2, $3, $4, $5, $6)
            `, [req.params.id, userId, lat, lon, accuracyMeters, captured]);

            return res.status(201).json({ success: true, message: 'GPS location update recorded.' });
        } catch (error) {
            console.error('Observer GPS update failed:', error.message);
            return res.status(500).json({ success: false, message: 'Unable to record GPS location.' });
        }
    });

    app.get('/api/admin/observer-locations', authenticate, requireAdmin, async (req, res) => {
        try {
            const result = await pool.query(`
                SELECT DISTINCT ON (l.assignment_id, l.observer_user_id)
                    l.assignment_id, l.observer_user_id,
                    l.latitude, l.longitude, l.accuracy_meters,
                    l.captured_at, l.received_at,
                    a.assignment_reference, a.assignment_title,
                    a.state_code, a.lga_code, a.ward_code, a.polling_unit_code,
                    a.status AS assignment_status
                FROM observer_location_updates l
                JOIN observer_assignments a ON a.id = l.assignment_id
                WHERE a.status = 'in_progress'
                  AND (a.scheduled_end IS NULL OR a.scheduled_end >= NOW())
                  AND ($1::text IS NULL OR a.state_code = $1)
                  AND ($2::text IS NULL OR a.lga_code = $2)
                  AND l.received_at > NOW() - INTERVAL '24 hours'
                ORDER BY l.assignment_id, l.observer_user_id, l.received_at DESC
                LIMIT 1000
            `, [req.query.stateCode || null, req.query.lgaCode || null]);

            return res.json({ success: true, count: result.rowCount, locations: result.rows });
        } catch (error) {
            console.error('Admin observer GPS retrieval failed:', error.message);
            return res.status(500).json({ success: false, message: 'Unable to retrieve observer locations.' });
        }
    });

    console.log('OBSERVER GPS MONITORING ROUTES: READY');
}

module.exports = registerObserverLocationRoutes;
