const express = require('express');
const crypto = require('crypto');

function registerObserverAssignmentRoutes(app, {
    pool,
    authenticate,
    requireAdmin,
    getUserId
}) {
    const admin = express.Router();
    const observer = express.Router();

    admin.use(authenticate, async (req, res, next) => {
        try {
            const role = await pool.query(
                'SELECT role FROM public.admin_roles WHERE user_id = $1 LIMIT 1',
                [String(getUserId(req))]
            );
            if (!role.rowCount || role.rows[0].role !== 'super_admin') {
                return res.status(403).json({
                    success: false,
                    message: 'Founder access required for national observer deployment management.'
                });
            }
            next();
        } catch (error) {
            console.error('Observer deployment founder authorization:', error.message);
            res.status(500).json({
                success: false,
                message: 'Unable to verify founder access.'
            });
        }
    });
    observer.use(authenticate);

    // ADMIN: CREATE AN OBSERVER ASSIGNMENT
    admin.post('/', async (req, res) => {
        try {
            const {
                observerUserId,
                stateCode,
                lgaCode,
                wardCode,
                pollingUnitCode,
                assignmentTitle,
                instructions,
                electionName,
                scheduledStart,
                scheduledEnd
            } = req.body;

            if (
                !observerUserId ||
                !stateCode ||
                !lgaCode ||
                !wardCode ||
                !pollingUnitCode ||
                !assignmentTitle
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Observer, state, LGA, ward, polling unit and assignment title are required.'
                });
            }

            if (String(assignmentTitle).length > 200) {
                return res.status(400).json({
                    success: false,
                    message: 'Assignment title must not exceed 200 characters.'
                });
            }

            if (
                scheduledStart &&
                scheduledEnd &&
                new Date(scheduledEnd) <= new Date(scheduledStart)
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Assignment end must be later than its start.'
                });
            }

            const verifiedObserver = await pool.query(`
                SELECT a.observer_id, p.state_code, p.lga_code, p.ward_code, p.polling_unit_code
                FROM public.observer_applications a
                JOIN public.member_profiles p ON p.user_id = a.user_id
                WHERE a.user_id = $1
                  AND a.status = 'approved'
                  AND a.observer_id IS NOT NULL
                LIMIT 1
            `, [String(observerUserId)]);

            if (!verifiedObserver.rowCount) {
                return res.status(403).json({
                    success: false,
                    message: 'Only members approved in Founder Observer Verification can receive observer assignments.'
                });
            }

            const observerProfile = verifiedObserver.rows[0];
            if (
                observerProfile.state_code !== String(stateCode) ||
                observerProfile.lga_code !== String(lgaCode) ||
                observerProfile.ward_code !== String(wardCode) ||
                observerProfile.polling_unit_code !== String(pollingUnitCode)
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Assignment polling unit must match the approved observer’s registered location.'
                });
            }

            if (
                (scheduledStart && !Number.isFinite(Date.parse(scheduledStart))) ||
                (scheduledEnd && !Number.isFinite(Date.parse(scheduledEnd)))
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Assignment schedule must contain valid dates.'
                });
            }

            const reference =
                'NPW-OBS-' + crypto.randomBytes(6).toString('hex').toUpperCase();

            const result = await pool.query(`
                INSERT INTO observer_assignments (
                    assignment_reference,
                    observer_user_id,
                    assigned_by,
                    state_code,
                    lga_code,
                    ward_code,
                    polling_unit_code,
                    assignment_title,
                    instructions,
                    election_name,
                    scheduled_start,
                    scheduled_end
                )
                VALUES (
                    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12
                )
                RETURNING *
            `, [
                reference,
                String(observerUserId),
                String(getUserId(req)),
                String(stateCode),
                String(lgaCode),
                wardCode || null,
                pollingUnitCode || null,
                assignmentTitle.trim(),
                instructions || null,
                electionName || null,
                scheduledStart || null,
                scheduledEnd || null
            ]);

            res.status(201).json({
                success: true,
                message: 'Observer assignment created.',
                assignment: result.rows[0]
            });
        } catch (error) {
            console.error('Create observer assignment:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to create observer assignment.'
            });
        }
    });

    // ADMIN: LIST AND FILTER ASSIGNMENTS
    admin.get('/', async (req, res) => {
        try {
            const {
                status,
                stateCode,
                lgaCode,
                observerUserId
            } = req.query;

            const limit = Math.min(
                Math.max(parseInt(req.query.limit, 10) || 1000, 1),
                1000
            );
            const offset = Math.max(
                parseInt(req.query.offset, 10) || 0,
                0
            );

            const result = await pool.query(`
                SELECT o.*,
                       p.full_name AS observer_full_name,
                       p.membership_id AS observer_membership_id,
                       a.observer_id
                FROM observer_assignments o
                LEFT JOIN public.member_profiles p ON p.user_id = o.observer_user_id
                LEFT JOIN public.observer_applications a
                  ON a.user_id = o.observer_user_id AND a.status = 'approved'
                WHERE ($1::text IS NULL OR o.status = $1)
                  AND ($2::text IS NULL OR o.state_code = $2)
                  AND ($3::text IS NULL OR o.lga_code = $3)
                  AND ($4::text IS NULL OR o.observer_user_id = $4)
                ORDER BY o.created_at DESC
                LIMIT $5 OFFSET $6
            `, [
                status || null,
                stateCode || null,
                lgaCode || null,
                observerUserId || null,
                limit,
                offset
            ]);

            res.json({
                success: true,
                count: result.rows.length,
                limit,
                offset,
                assignments: result.rows
            });
        } catch (error) {
            console.error('List observer assignments:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to load observer assignments.'
            });
        }
    });

    // ADMIN: UPDATE OR CANCEL AN ASSIGNMENT
    admin.patch('/:id', async (req, res) => {
        try {
            const { id } = req.params;
            const {
                instructions,
                adminNote,
                scheduledStart,
                scheduledEnd,
                status
            } = req.body;

            const allowedStatuses = [
                'assigned',
                'accepted',
                'declined',
                'in_progress',
                'completed',
                'cancelled'
            ];

            if (status && !allowedStatuses.includes(status)) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid assignment status.'
                });
            }

            const result = await pool.query(`
                UPDATE observer_assignments
                SET
                    instructions = COALESCE($2, instructions),
                    admin_note = COALESCE($3, admin_note),
                    scheduled_start = COALESCE($4, scheduled_start),
                    scheduled_end = COALESCE($5, scheduled_end),
                    status = COALESCE($6, status),
                    updated_at = NOW()
                WHERE id = $1
                RETURNING *
            `, [
                id,
                instructions ?? null,
                adminNote ?? null,
                scheduledStart ?? null,
                scheduledEnd ?? null,
                status || null
            ]);

            if (!result.rowCount) {
                return res.status(404).json({
                    success: false,
                    message: 'Assignment not found.'
                });
            }

            res.json({
                success: true,
                message: 'Assignment updated.',
                assignment: result.rows[0]
            });
        } catch (error) {
            console.error('Update observer assignment:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to update assignment.'
            });
        }
    });

    // OBSERVER: VIEW PERSONAL ASSIGNMENTS
    observer.get('/assignments', async (req, res) => {
        try {
            const result = await pool.query(`
                SELECT *
                FROM observer_assignments
                WHERE observer_user_id = $1
                ORDER BY
                    CASE
                        WHEN status IN ('assigned','accepted','in_progress') THEN 0
                        ELSE 1
                    END,
                    scheduled_start ASC NULLS LAST,
                    created_at DESC
                LIMIT 1000
            `, [String(getUserId(req))]);

            res.json({
                success: true,
                count: result.rows.length,
                assignments: result.rows
            });
        } catch (error) {
            console.error('Observer assignments:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to load your assignments.'
            });
        }
    });

    // OBSERVER: RESPOND TO AN ASSIGNMENT
    observer.patch('/assignments/:id/status', async (req, res) => {
        try {
            const { status, responseNote } = req.body;

            const transitions = {
                accepted: ['assigned'],
                declined: ['assigned'],
                in_progress: ['accepted'],
                completed: ['in_progress']
            };

            if (!transitions[status]) {
                return res.status(400).json({
                    success: false,
                    message: 'Observers may accept, decline, start or complete an assignment.'
                });
            }

            const result = await pool.query(`
                UPDATE observer_assignments
                SET
                    status = $3,
                    response_note = COALESCE($4, response_note),
                    accepted_at = CASE
                        WHEN $3 = 'accepted' THEN NOW()
                        ELSE accepted_at
                    END,
                    started_at = CASE
                        WHEN $3 = 'in_progress' THEN NOW()
                        ELSE started_at
                    END,
                    completed_at = CASE
                        WHEN $3 = 'completed' THEN NOW()
                        ELSE completed_at
                    END,
                    updated_at = NOW()
                WHERE id = $1
                  AND observer_user_id = $2
                  AND status = ANY($5::text[])
                RETURNING *
            `, [
                req.params.id,
                String(getUserId(req)),
                status,
                responseNote || null,
                transitions[status]
            ]);

            if (!result.rowCount) {
                return res.status(409).json({
                    success: false,
                    message: 'Assignment not found or this status change is not allowed.'
                });
            }

            res.json({
                success: true,
                message: 'Assignment response recorded.',
                assignment: result.rows[0]
            });
        } catch (error) {
            console.error('Observer assignment response:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to update assignment.'
            });
        }
    });


    // OBSERVER ATTENDANCE: CHECK IN
    observer.post('/assignments/:id/check-in', async (req, res) => {
        try {
            const { latitude, longitude, note } = req.body;

            if (latitude != null &&
                (Number(latitude) < -90 || Number(latitude) > 90)) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid latitude.'
                });
            }

            if (longitude != null &&
                (Number(longitude) < -180 || Number(longitude) > 180)) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid longitude.'
                });
            }

            const result = await pool.query(`
                INSERT INTO observer_attendance (
                    assignment_id,
                    observer_user_id,
                    attendance_status,
                    check_in_at,
                    check_in_latitude,
                    check_in_longitude,
                    check_in_note
                )
                SELECT
                    id,
                    observer_user_id,
                    CASE
                        WHEN scheduled_start IS NOT NULL
                         AND NOW() > scheduled_start + INTERVAL '15 minutes'
                        THEN 'late'
                        ELSE 'present'
                    END,
                    NOW(),
                    $3,
                    $4,
                    $5
                FROM observer_assignments
                WHERE id = $1
                  AND observer_user_id = $2
                  AND status IN ('accepted', 'in_progress')
                ON CONFLICT (assignment_id)
                DO UPDATE SET
                    attendance_status = CASE
                        WHEN observer_attendance.check_out_at IS NULL
                        THEN observer_attendance.attendance_status
                        ELSE observer_attendance.attendance_status
                    END
                WHERE observer_attendance.check_out_at IS NULL
                RETURNING *
            `, [
                req.params.id,
                String(getUserId(req)),
                latitude ?? null,
                longitude ?? null,
                note || null
            ]);

            if (!result.rowCount) {
                return res.status(409).json({
                    success: false,
                    message: 'Assignment unavailable, not accepted, or attendance already recorded.'
                });
            }

            await pool.query(`
                UPDATE observer_assignments
                SET status = 'in_progress',
                    started_at = COALESCE(started_at, NOW()),
                    updated_at = NOW()
                WHERE id = $1
                  AND observer_user_id = $2
                  AND status = 'accepted'
            `, [req.params.id, String(getUserId(req))]);

            res.json({
                success: true,
                message: 'Observer check-in recorded.',
                attendance: result.rows[0]
            });

        } catch (error) {
            console.error('Observer check-in:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to record observer check-in.'
            });
        }
    });

    // OBSERVER ATTENDANCE: CHECK OUT
    observer.post('/assignments/:id/check-out', async (req, res) => {
        try {
            const { latitude, longitude, note } = req.body;

            if (latitude != null &&
                (Number(latitude) < -90 || Number(latitude) > 90)) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid latitude.'
                });
            }

            if (longitude != null &&
                (Number(longitude) < -180 || Number(longitude) > 180)) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid longitude.'
                });
            }

            const result = await pool.query(`
                UPDATE observer_attendance
                SET
                    check_out_at = NOW(),
                    check_out_latitude = $3,
                    check_out_longitude = $4,
                    check_out_note = $5,
                    attendance_status = 'checked_out',
                    updated_at = NOW()
                WHERE assignment_id = $1
                  AND observer_user_id = $2
                  AND check_in_at IS NOT NULL
                  AND check_out_at IS NULL
                RETURNING *
            `, [
                req.params.id,
                String(getUserId(req)),
                latitude ?? null,
                longitude ?? null,
                note || null
            ]);

            if (!result.rowCount) {
                return res.status(409).json({
                    success: false,
                    message: 'No active attendance record found.'
                });
            }

            res.json({
                success: true,
                message: 'Observer check-out recorded.',
                attendance: result.rows[0]
            });

        } catch (error) {
            console.error('Observer check-out:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to record observer check-out.'
            });
        }
    });

    // OBSERVER: VIEW PERSONAL ATTENDANCE
    observer.get('/attendance', async (req, res) => {
        try {
            const result = await pool.query(`
                SELECT
                    a.*,
                    o.assignment_reference,
                    o.assignment_title,
                    o.state_code,
                    o.lga_code,
                    o.ward_code,
                    o.polling_unit_code
                FROM observer_attendance a
                JOIN observer_assignments o
                  ON o.id = a.assignment_id
                WHERE a.observer_user_id = $1
                ORDER BY a.created_at DESC
                LIMIT 1000
            `, [String(getUserId(req))]);

            res.json({
                success: true,
                count: result.rows.length,
                attendance: result.rows
            });

        } catch (error) {
            console.error('Observer attendance:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to load attendance records.'
            });
        }
    });

    // ADMIN: NATIONAL OBSERVER ATTENDANCE
    admin.get('/attendance', async (req, res) => {
        try {
            const limit = Math.min(
                Math.max(parseInt(req.query.limit, 10) || 1000, 1),
                1000
            );

            const offset = Math.max(
                parseInt(req.query.offset, 10) || 0,
                0
            );

            const result = await pool.query(`
                SELECT
                    a.*,
                    o.assignment_reference,
                    o.assignment_title,
                    o.state_code,
                    o.lga_code,
                    o.ward_code,
                    o.polling_unit_code
                FROM observer_attendance a
                JOIN observer_assignments o
                  ON o.id = a.assignment_id
                WHERE ($1::text IS NULL
                       OR a.attendance_status = $1)
                  AND ($2::text IS NULL
                       OR o.state_code = $2)
                  AND ($3::text IS NULL
                       OR o.lga_code = $3)
                ORDER BY a.created_at DESC
                LIMIT $4 OFFSET $5
            `, [
                req.query.status || null,
                req.query.stateCode || null,
                req.query.lgaCode || null,
                limit,
                offset
            ]);

            res.json({
                success: true,
                count: result.rows.length,
                limit,
                offset,
                attendance: result.rows
            });

        } catch (error) {
            console.error('Admin observer attendance:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to load national attendance.'
            });
        }
    });

    // ADMIN: NATIONAL DEPLOYMENT SUMMARY
    admin.get('/deployment-summary', async (req, res) => {
        try {
            const result = await pool.query(`
                SELECT
                    state_code,
                    lga_code,
                    COUNT(*)::INTEGER AS total_assignments,
                    COUNT(*) FILTER (
                        WHERE status = 'assigned'
                    )::INTEGER AS assigned,
                    COUNT(*) FILTER (
                        WHERE status = 'accepted'
                    )::INTEGER AS accepted,
                    COUNT(*) FILTER (
                        WHERE status = 'in_progress'
                    )::INTEGER AS in_progress,
                    COUNT(*) FILTER (
                        WHERE status = 'completed'
                    )::INTEGER AS completed,
                    COUNT(*) FILTER (
                        WHERE status = 'cancelled'
                    )::INTEGER AS cancelled
                FROM observer_assignments
                GROUP BY state_code, lga_code
                ORDER BY state_code, lga_code
            `);

            res.json({
                success: true,
                locations: result.rows
            });

        } catch (error) {
            console.error('Observer deployment summary:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to load deployment summary.'
            });
        }
    });

    app.use('/api/admin/observer-assignments', admin);
    app.use('/api/observer', observer);
}

module.exports = registerObserverAssignmentRoutes;
