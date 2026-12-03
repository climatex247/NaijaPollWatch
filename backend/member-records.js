const express = require('express');

function createMemberRecordsRouter(pool, authenticate, getUserId) {
  if (!pool || !authenticate || !getUserId) {
    throw new Error('Member records require authentication and database');
  }

  const router = express.Router();
  router.use(authenticate);

  router.get('/', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, record_type, title, details,
                reference_id, created_at
         FROM member_records
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 200`,
        [getUserId(req)]
      );

      res.json({ records: result.rows });
    } catch (error) {
      console.error('Member records:', error);
      res.status(500).json({ error: 'Could not load member records' });
    }
  });

  router.get('/activity', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, activity_type, description,
                reference_id, created_at
         FROM member_activity
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 100`,
        [getUserId(req)]
      );

      res.json({ activities: result.rows });
    } catch (error) {
      console.error('Member activity:', error);
      res.status(500).json({ error: 'Could not load activity history' });
    }
  });

  return router;
}

module.exports = createMemberRecordsRouter;
