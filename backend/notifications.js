const express = require('express');

function createNotificationsRouter(pool, authenticate, getUserId) {
  const router = express.Router();
  router.use(authenticate);

  router.get('/', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, title, message, notification_type,
                reference_id, is_read, created_at
         FROM notifications
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 100`,
        [getUserId(req)]
      );

      res.json({ notifications: result.rows });
    } catch (error) {
      console.error('Notifications:', error);
      res.status(500).json({ error: 'Could not load notifications' });
    }
  });

  router.get('/unread-count', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT COUNT(*)::int AS count
         FROM notifications
         WHERE user_id = $1 AND is_read = FALSE`,
        [getUserId(req)]
      );

      res.json({ count: result.rows[0].count });
    } catch (error) {
      res.status(500).json({ error: 'Could not retrieve unread count' });
    }
  });

  router.patch('/:id/read', async (req, res) => {
    try {
      const result = await pool.query(
        `UPDATE notifications
         SET is_read = TRUE
         WHERE id = $1 AND user_id = $2
         RETURNING id, is_read`,
        [req.params.id, getUserId(req)]
      );

      if (!result.rowCount) {
        return res.status(404).json({ error: 'Notification not found' });
      }

      res.json({ success: true, notification: result.rows[0] });
    } catch (error) {
      res.status(500).json({ error: 'Could not update notification' });
    }
  });

  router.patch('/read-all', async (req, res) => {
    try {
      const result = await pool.query(
        `UPDATE notifications SET is_read = TRUE
         WHERE user_id = $1 AND is_read = FALSE`,
        [getUserId(req)]
      );

      res.json({ success: true, updated: result.rowCount });
    } catch (error) {
      res.status(500).json({ error: 'Could not update notifications' });
    }
  });

  return router;
}

module.exports = createNotificationsRouter;
