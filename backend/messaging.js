const express = require('express');

function createMessagingRouter(pool, authenticate, getUserId) {
  if (!pool || !authenticate || !getUserId) {
    throw new Error('Messaging requires a database pool and authentication');
  }

  const router = express.Router();

  router.use(authenticate);

  async function isMember(conversationId, userId) {
    const result = await pool.query(
      `SELECT 1 FROM conversation_members
       WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId]
    );
    return result.rowCount > 0;
  }

  // Start a private conversation.
  router.post('/conversations', async (req, res) => {
    const userId = getUserId(req);
    const otherUserId = String(req.body?.participantId || '').trim();

    if (!userId || !otherUserId || userId === otherUserId) {
      return res.status(400).json({ error: 'A valid participant is required' });
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const existing = await client.query(
        `SELECT c.id
         FROM conversations c
         JOIN conversation_members a ON a.conversation_id = c.id
         JOIN conversation_members b ON b.conversation_id = c.id
         WHERE a.user_id = $1 AND b.user_id = $2
           AND (SELECT COUNT(*) FROM conversation_members m
                WHERE m.conversation_id = c.id) = 2
         LIMIT 1`,
        [userId, otherUserId]
      );

      if (existing.rows.length) {
        await client.query('COMMIT');
        return res.json({ conversationId: existing.rows[0].id });
      }

      const conversation = await client.query(
        'INSERT INTO conversations DEFAULT VALUES RETURNING id'
      );

      const conversationId = conversation.rows[0].id;

      await client.query(
        `INSERT INTO conversation_members (conversation_id, user_id)
         VALUES ($1, $2), ($1, $3)`,
        [conversationId, userId, otherUserId]
      );

      await client.query('COMMIT');
      res.status(201).json({ conversationId });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Create conversation error:', error);
      res.status(500).json({ error: 'Could not create conversation' });
    } finally {
      client.release();
    }
  });

  // List the authenticated member's conversations.
  router.get('/conversations', async (req, res) => {
    try {
      const userId = getUserId(req);

      const result = await pool.query(
        `SELECT c.id, c.created_at, c.updated_at,
                m.body AS last_message,
                m.created_at AS last_message_at
         FROM conversation_members cm
         JOIN conversations c ON c.id = cm.conversation_id
         LEFT JOIN LATERAL (
           SELECT body, created_at
           FROM messages
           WHERE conversation_id = c.id AND deleted_at IS NULL
           ORDER BY created_at DESC LIMIT 1
         ) m ON TRUE
         WHERE cm.user_id = $1
         ORDER BY COALESCE(m.created_at, c.created_at) DESC`,
        [userId]
      );

      res.json({ conversations: result.rows });
    } catch (error) {
      console.error('List conversations error:', error);
      res.status(500).json({ error: 'Could not load conversations' });
    }
  });

  // Read conversation messages.
  router.get('/conversations/:id/messages', async (req, res) => {
    try {
      const userId = getUserId(req);
      const conversationId = req.params.id;

      if (!(await isMember(conversationId, userId))) {
        return res.status(404).json({ error: 'Conversation not found' });
      }

      const result = await pool.query(
        `SELECT id, sender_id, body, created_at, edited_at
         FROM messages
         WHERE conversation_id = $1 AND deleted_at IS NULL
         ORDER BY created_at ASC
         LIMIT 200`,
        [conversationId]
      );

      await pool.query(
        `UPDATE conversation_members
         SET last_read_at = NOW()
         WHERE conversation_id = $1 AND user_id = $2`,
        [conversationId, userId]
      );

      res.json({ messages: result.rows });
    } catch (error) {
      console.error('Read messages error:', error);
      res.status(500).json({ error: 'Could not load messages' });
    }
  });

  // Send a message.
  router.post('/conversations/:id/messages', async (req, res) => {
    const userId = getUserId(req);
    const conversationId = req.params.id;
    const body = typeof req.body?.body === 'string'
      ? req.body.body.trim()
      : '';

    if (!body || body.length > 5000) {
      return res.status(400).json({ error: 'Message must contain 1–5000 characters' });
    }

    try {
      if (!(await isMember(conversationId, userId))) {
        return res.status(404).json({ error: 'Conversation not found' });
      }

      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        const result = await client.query(
          `INSERT INTO messages (conversation_id, sender_id, body)
           VALUES ($1, $2, $3)
           RETURNING id, conversation_id, sender_id, body, created_at`,
          [conversationId, userId, body]
        );

        await client.query(
          'UPDATE conversations SET updated_at = NOW() WHERE id = $1',
          [conversationId]
        );

        await client.query('COMMIT');
        res.status(201).json({ message: result.rows[0] });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('Send message error:', error);
      res.status(500).json({ error: 'Could not send message' });
    }
  });

  return router;
}

module.exports = createMessagingRouter;
