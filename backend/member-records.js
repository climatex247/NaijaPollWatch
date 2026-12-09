const express = require('express');

function createMemberRecordsRouter(pool, authenticate, getUserId) {
  if (!pool || !authenticate || !getUserId) {
    throw new Error('Member records require authentication and database');
  }

  const router = express.Router();
  router.use(authenticate);

  router.get('/', async (req, res) => {
    try {
      const userId = getUserId(req);
      const [profile, records] = await Promise.all([
        pool.query(
          `SELECT membership_id, full_name, phone, membership_category,
                  state, lga, ward, polling_unit, created_at, updated_at
           FROM public.member_profiles WHERE user_id = $1 LIMIT 1`,
          [userId]
        ),
        pool.query(
          `SELECT id, record_type, title, details, reference_id, created_at
           FROM member_records WHERE user_id = $1
           ORDER BY created_at DESC LIMIT 200`,
          [userId]
        )
      ]);

      res.json({
        success: true,
        member: profile.rows[0] || null,
        records: records.rows
      });
    } catch (error) {
      console.error('Member records:', error);
      res.status(500).json({ error: 'Could not load member records' });
    }
  });

  router.get('/activity', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, activity_type, description, reference_id, created_at
         FROM member_activity WHERE user_id = $1
         ORDER BY created_at DESC LIMIT 100`,
        [getUserId(req)]
      );
      res.json({ success: true, activities: result.rows });
    } catch (error) {
      console.error('Member activity:', error);
      res.status(500).json({ error: 'Could not load activity history' });
    }
  });

  return router;
}

module.exports = createMemberRecordsRouter;
