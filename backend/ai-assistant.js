const express = require('express');

function createAIAssistantRouter(pool, authenticate, getUserId) {
  if (!pool || !authenticate || !getUserId) {
    throw new Error('AI assistant requires authentication and database');
  }

  const router = express.Router();
  router.use(authenticate);

  const endpoint = process.env.AI_API_URL;
  const apiKey = process.env.AI_API_KEY;
  const model = process.env.AI_MODEL;

  router.post('/conversations', async (req, res) => {
    try {
      const result = await pool.query(
        `INSERT INTO ai_conversations (user_id)
         VALUES ($1) RETURNING id, title, created_at`,
        [getUserId(req)]
      );
      res.status(201).json({ conversation: result.rows[0] });
    } catch (error) {
      console.error('AI conversation:', error);
      res.status(500).json({ error: 'Could not create conversation' });
    }
  });

  router.get('/conversations', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, title, created_at, updated_at
         FROM ai_conversations
         WHERE user_id = $1
         ORDER BY updated_at DESC LIMIT 50`,
        [getUserId(req)]
      );
      res.json({ conversations: result.rows });
    } catch (error) {
      res.status(500).json({ error: 'Could not load conversations' });
    }
  });

  router.get('/conversations/:id/messages', async (req, res) => {
    try {
      const owner = await pool.query(
        `SELECT id FROM ai_conversations
         WHERE id = $1 AND user_id = $2`,
        [req.params.id, getUserId(req)]
      );

      if (!owner.rowCount) {
        return res.status(404).json({ error: 'Conversation not found' });
      }

      const result = await pool.query(
        `SELECT id, role, content, created_at
         FROM ai_messages
         WHERE conversation_id = $1 AND user_id = $2
         ORDER BY created_at ASC LIMIT 100`,
        [req.params.id, getUserId(req)]
      );

      res.json({ messages: result.rows });
    } catch (error) {
      res.status(500).json({ error: 'Could not load AI messages' });
    }
  });

  router.post('/conversations/:id/messages', async (req, res) => {
    const userId = getUserId(req);
    const content = typeof req.body?.content === 'string'
      ? req.body.content.trim() : '';

    if (!content || content.length > 4000) {
      return res.status(400).json({
        error: 'Message must contain 1–4000 characters'
      });
    }

    if (!endpoint || !apiKey || !model) {
      return res.status(503).json({
        error: 'AI service is not configured yet'
      });
    }

    try {
      const owner = await pool.query(
        `SELECT id FROM ai_conversations
         WHERE id = $1 AND user_id = $2`,
        [req.params.id, userId]
      );

      if (!owner.rowCount) {
        return res.status(404).json({ error: 'Conversation not found' });
      }

      const history = await pool.query(
        `SELECT role, content FROM ai_messages
         WHERE conversation_id = $1 AND user_id = $2
         ORDER BY created_at DESC LIMIT 12`,
        [req.params.id, userId]
      );

      const messages = [
        {
          role: 'system',
          content:
            'You are the Naija Poll Watch assistant. Provide neutral, ' +
            'factual civic and election information. Do not present ' +
            'unverified allegations as facts. Encourage users to submit ' +
            'evidence through official reporting channels when appropriate.'
        },
        ...history.rows.reverse(),
        { role: 'user', content }
      ];

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ model, messages })
      });

      if (!response.ok) {
        console.error('AI provider returned:', response.status);
        return res.status(502).json({ error: 'AI service unavailable' });
      }

      const data = await response.json();
      const answer = data.choices?.[0]?.message?.content;

      if (typeof answer !== 'string' || !answer.trim()) {
        return res.status(502).json({ error: 'AI returned an empty response' });
      }

      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        await client.query(
          `INSERT INTO ai_messages
           (conversation_id, user_id, role, content)
           VALUES ($1, $2, 'user', $3), ($1, $2, 'assistant', $4)`,
          [req.params.id, userId, content, answer]
        );

        await client.query(
          `UPDATE ai_conversations SET updated_at = NOW()
           WHERE id = $1 AND user_id = $2`,
          [req.params.id, userId]
        );

        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }

      res.json({ answer });
    } catch (error) {
      console.error('AI assistant error:', error);
      res.status(500).json({ error: 'Could not process AI request' });
    }
  });

  return router;
}

module.exports = createAIAssistantRouter;
