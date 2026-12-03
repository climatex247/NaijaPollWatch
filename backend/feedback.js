const express = require('express');

function createFeedbackRouter(pool, authenticate, getUserId) {
  if (!pool || !authenticate || !getUserId) {
    throw new Error('Feedback requires a database pool and authentication');
  }

  const router = express.Router();
  router.use(authenticate);

  router.post('/', async (req, res) => {
    const userId = getUserId(req);
    const { category, subject, message } = req.body || {};

    const allowed = [
      'suggestion', 'complaint', 'bug', 'experience', 'other'
    ];

    if (!userId || !allowed.includes(category)) {
      return res.status(400).json({ error: 'Invalid feedback category' });
    }

    if (
      typeof subject !== 'string' ||
      !subject.trim() ||
      subject.trim().length > 160 ||
      typeof message !== 'string' ||
      message.trim().length < 5 ||
      message.trim().length > 5000
    ) {
      return res.status(400).json({ error: 'Please provide a valid subject and message' });
    }

    try {
      const result = await pool.query(
        `INSERT INTO member_feedback (user_id, category, subject, message)
         VALUES ($1, $2, $3, $4)
         RETURNING id, category, subject, message, status, created_at`,
        [userId, category, subject.trim(), message.trim()]
      );

      res.status(201).json({
        success: true,
        feedback: result.rows[0]
      });
    } catch (error) {
      console.error('Feedback submission error:', error);
      res.status(500).json({ error: 'Could not submit feedback' });
    }
  });

  router.get('/mine', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, category, subject, message, status,
                admin_response, created_at, updated_at
         FROM member_feedback
         WHERE user_id = $1
         ORDER BY created_at DESC`,
        [getUserId(req)]
      );

      res.json({ feedback: result.rows });
    } catch (error) {
      console.error('Feedback history error:', error);
      res.status(500).json({ error: 'Could not load feedback history' });
    }
  });

  return router;
}

module.exports = createFeedbackRouter;
