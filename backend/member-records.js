const express = require('express');

function createMemberRecordsRouter(pool, authenticate, getUserId) {
  if (!pool || !authenticate || !getUserId) {
    throw new Error('Member records require authentication and database');
  }

  const router = express.Router();
  router.use(authenticate);

  // Member-specific history is assembled from the actual report and observer
  // tables. Every query is scoped to the authenticated member.
  router.get('/', async (req, res) => {
    try {
      const userId = String(getUserId(req));
      const [profile, records, reports, incidents, observations, observerApplication] =
        await Promise.all([
          pool.query(
            `SELECT p.membership_id, p.full_name, p.phone, p.membership_category,
                    p.state, p.lga, p.ward, p.polling_unit, p.created_at, p.updated_at,
                    u.email
             FROM public.member_profiles p
             LEFT JOIN neon_auth."user" u ON u.id::text = p.user_id
             WHERE p.user_id = $1 LIMIT 1`,
            [userId]
          ),
          pool.query(
            `SELECT id::text AS id, record_type, title, details, reference_id, created_at
             FROM public.member_records WHERE user_id = $1
             ORDER BY created_at DESC LIMIT 200`,
            [userId]
          ),
          pool.query(
            `SELECT id::text AS id, 'election_report' AS record_type,
                    COALESCE(report_reference, 'Election report') AS title,
                    jsonb_build_object(
                      'election_type', election_type,
                      'state', state, 'lga', lga, 'ward', ward,
                      'polling_unit', polling_unit,
                      'incident_category', incident_category,
                      'description', incident_description,
                      'status', status
                    ) AS details,
                    report_reference AS reference_id, created_at
             FROM public.election_reports WHERE user_id = $1
             ORDER BY created_at DESC LIMIT 200`,
            [userId]
          ),
          pool.query(
            `SELECT id::text AS id, 'election_incident' AS record_type,
                    COALESCE(incident_reference, title) AS title,
                    jsonb_build_object(
                      'incident_type', incident_type, 'description', description,
                      'state_code', state_code, 'lga_code', lga_code,
                      'ward_code', ward_code, 'polling_unit_code', polling_unit_code,
                      'severity', severity, 'status', status,
                      'occurred_at', occurred_at
                    ) AS details,
                    incident_reference AS reference_id, created_at
             FROM public.election_incidents WHERE reporter_user_id = $1
             ORDER BY created_at DESC LIMIT 200`,
            [userId]
          ),
          pool.query(
            `SELECT id::text AS id, 'polling_unit_observation' AS record_type,
                    COALESCE(observation_reference, title) AS title,
                    jsonb_build_object(
                      'observation_type', observation_type, 'description', description,
                      'state_code', state_code, 'lga_code', lga_code,
                      'ward_code', ward_code, 'polling_unit_code', polling_unit_code,
                      'severity', severity, 'status', status, 'observed_at', observed_at
                    ) AS details,
                    observation_reference AS reference_id, created_at
             FROM public.polling_unit_observations WHERE observer_user_id = $1
             ORDER BY created_at DESC LIMIT 200`,
            [userId]
          ),
          pool.query(
            `SELECT id::text AS id, 'observer_application' AS record_type,
                    'Election observer application' AS title,
                    jsonb_build_object(
                      'status', status, 'application_note', application_note,
                      'observer_id', observer_id, 'review_note', review_note,
                      'submitted_at', submitted_at, 'reviewed_at', reviewed_at
                    ) AS details,
                    observer_id AS reference_id, submitted_at AS created_at
             FROM public.observer_applications WHERE user_id = $1 LIMIT 1`,
            [userId]
          )
        ]);

      const combined = [
        ...records.rows, ...reports.rows, ...incidents.rows,
        ...observations.rows, ...observerApplication.rows
      ].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
       .slice(0, 500);

      res.json({
        success: true,
        member: profile.rows[0] || null,
        records: combined
      });
    } catch (error) {
      console.error('Member records:', error.message);
      res.status(500).json({ success: false, error: 'Could not load member records' });
    }
  });

  router.get('/activity', async (req, res) => {
    try {
      const userId = String(getUserId(req));
      const result = await pool.query(
        `SELECT id, activity_type, description, reference_id, created_at
         FROM (
           SELECT id::text AS id, activity_type, description, reference_id, created_at
           FROM public.member_activity WHERE user_id = $1
           UNION ALL
           SELECT id::text, 'election_report_submitted',
                  'Submitted election report: ' || COALESCE(report_reference, incident_category),
                  report_reference, created_at
           FROM public.election_reports WHERE user_id = $1
           UNION ALL
           SELECT id::text, 'election_incident_submitted',
                  'Submitted election incident: ' || COALESCE(title, incident_type),
                  incident_reference, created_at
           FROM public.election_incidents WHERE reporter_user_id = $1
           UNION ALL
           SELECT id::text, 'polling_unit_observation_submitted',
                  'Submitted polling-unit observation: ' || COALESCE(title, observation_type),
                  observation_reference, created_at
           FROM public.polling_unit_observations WHERE observer_user_id = $1
           UNION ALL
           SELECT id::text, 'observer_application_updated',
                  'Observer application status: ' || status,
                  observer_id, updated_at
           FROM public.observer_applications WHERE user_id = $1
         ) activity
         ORDER BY created_at DESC LIMIT 200`,
        [userId]
      );
      res.json({ success: true, activities: result.rows });
    } catch (error) {
      console.error('Member activity:', error.message);
      res.status(500).json({ success: false, error: 'Could not load activity history' });
    }
  });

  return router;
}

module.exports = createMemberRecordsRouter;
