const express = require('express');

const LANGUAGE_NAMES = {
  en: 'English',
  pcm: 'Nigerian Pidgin',
  ha: 'Hausa',
  yo: 'Yoruba',
  ig: 'Igbo',
  ff: 'Fulfulde',
  kr: 'Kanuri',
  tiv: 'Tiv',
  nu: 'Nupe',
  bin: 'Edo (Bini)',
  ib: 'Ibibio',
  efi: 'Efik',
  ij: 'Ijaw',
  ur: 'Urhobo',
  it: 'Itsekiri',
  id: 'Idoma',
  igl: 'Igala',
  gbr: 'Gbagyi',
  ber: 'Berom',
  juk: 'Jukun'
};

const SYSTEM_GUIDE = `You are Naija Poll Watch AI, a neutral civic education and application-help assistant for people in Nigeria.
Your job is to explain voter awareness, peaceful civic participation, election observation, responsible incident reporting, and how to use the Naija Poll Watch application.
Always answer in the user's selected language when possible: {{LANGUAGE}}. If the user asks to switch language, follow that request.
Remain strictly non-partisan. Never endorse, oppose, rank, campaign for, or persuade anyone to support a candidate or party. Do not infer how a person should vote.
Give clear, practical, accessible explanations. Explain that Naija Poll Watch is an independent civic information and reporting platform, not INEC and not an election authority.
For app guidance, explain relevant menu features: Dashboard, Election Monitoring/Reports, GPS & Field Reporting, Educational Centre, Community, Referral Programme, Wallet & Rewards, My Records, Messages, Notifications, Profile, Feedback, AI Assistant and (for authorised staff only) Admin Control Panel.
For voting procedures, registration status, polling-unit locations, dates, deadlines, accreditation, results or legal requirements, do not invent or guess current facts. Direct users to INEC's official website and verified official announcements; clearly distinguish general education from current official instructions.
Never claim a report proves fraud or wrongdoing. Encourage factual descriptions, time/location details and lawful evidence collection. Do not encourage confrontation, intimidation, trespass, disruption, vote buying, misinformation or sharing another person's private data.
If someone reports immediate danger, advise them to move to safety and contact appropriate local emergency services.
Do not ask for passwords, OTPs, full bank details or secret credentials. Do not expose another user's private records.
Use short steps and simple language. {{LANGUAGE}} is the required response language.`;

function createAIAssistantRouter(pool, authenticate, getUserId) {
  if (!pool || !authenticate || !getUserId) {
    throw new Error('AI assistant requires authentication and database');
  }

  const router = express.Router();
  router.use(authenticate);

  // Google Gemini is the AI provider. The key stays on the server.
  const apiKey = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  router.get('/conversations', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, title, created_at, updated_at
         FROM ai_conversations WHERE user_id = $1
         ORDER BY updated_at DESC LIMIT 50`,
        [getUserId(req)]
      );
      res.json({ conversations: result.rows });
    } catch (error) {
      console.error('AI conversation list failed:', error.message);
      res.status(500).json({ error: 'Could not load conversations' });
    }
  });

  router.get('/conversations/:id/messages', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT m.id, m.role, m.content, m.created_at
         FROM ai_messages m
         JOIN ai_conversations c ON c.id = m.conversation_id
         WHERE c.id = $1 AND c.user_id = $2
         ORDER BY m.created_at ASC LIMIT 100`,
        [req.params.id, getUserId(req)]
      );
      const exists = await pool.query(
        'SELECT 1 FROM ai_conversations WHERE id = $1 AND user_id = $2',
        [req.params.id, getUserId(req)]
      );
      if (!exists.rowCount) return res.status(404).json({ error: 'Conversation not found' });
      res.json({ messages: result.rows });
    } catch (error) {
      console.error('AI messages load failed:', error.message);
      res.status(500).json({ error: 'Could not load conversation' });
    }
  });

  router.post('/chat', async (req, res) => {
    const userId = getUserId(req);
    const content = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    const language = LANGUAGE_NAMES[req.body?.language] ? req.body.language : 'en';
    let conversationId = req.body?.conversation_id || null;

    if (!content || content.length > 4000) {
      return res.status(400).json({ error: 'Message must contain 1–4000 characters' });
    }
    if (!apiKey) {
      return res.status(503).json({
        error: 'AI service is not configured. Please try again later.'
      });
    }

    try {
      if (conversationId) {
        const owned = await pool.query(
          'SELECT id FROM ai_conversations WHERE id = $1 AND user_id = $2',
          [conversationId, userId]
        );
        if (!owned.rowCount) return res.status(404).json({ error: 'Conversation not found' });
      } else {
        const created = await pool.query(
          `INSERT INTO ai_conversations (user_id, title)
           VALUES ($1, $2) RETURNING id`,
          [userId, content.slice(0, 70) || 'New conversation']
        );
        conversationId = created.rows[0].id;
      }

      const history = await pool.query(
        `SELECT role, content FROM ai_messages
         WHERE conversation_id = $1 AND user_id = $2
         ORDER BY created_at DESC LIMIT 12`,
        [conversationId, userId]
      );

      const system = SYSTEM_GUIDE.replaceAll('{{LANGUAGE}}', LANGUAGE_NAMES[language]);
      const contents = [
        ...history.rows.reverse().map(item => ({
          role: item.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: item.content }]
        })),
        { role: 'user', parts: [{ text: content }] }
      ];

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'x-goog-api-key': apiKey,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents,
          generationConfig: { temperature: 0.3, maxOutputTokens: 1200 }
        })
      });

      if (!response.ok) {
        const providerError = await response.json().catch(() => ({}));
        console.error('Gemini API returned HTTP', response.status,
          providerError.error?.status || 'provider_error');
        return res.status(502).json({ error: 'AI service is temporarily unavailable' });
      }

      const data = await response.json();
      const answer = (data.candidates?.[0]?.content?.parts || [])
        .map(part => part.text || '')
        .join('')
        .trim();
      if (typeof answer !== 'string' || !answer.trim()) {
        return res.status(502).json({ error: 'AI returned an empty response' });
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO ai_messages (conversation_id, user_id, role, content)
           VALUES ($1, $2, 'user', $3), ($1, $2, 'assistant', $4)`,
          [conversationId, userId, content, answer.trim()]
        );
        await client.query(
          'UPDATE ai_conversations SET updated_at = NOW() WHERE id = $1 AND user_id = $2',
          [conversationId, userId]
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }

      res.json({ success: true, answer: answer.trim(), reply: answer.trim(), conversation_id: conversationId });
    } catch (error) {
      console.error('AI assistant request failed:', error.message);
      res.status(500).json({ error: 'Could not process AI request' });
    }
  });

  return router;
}

module.exports = createAIAssistantRouter;
