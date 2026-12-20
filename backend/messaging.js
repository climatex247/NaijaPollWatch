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

  // Search member directory by name or membership number only.
  router.get('/members/search', async (req, res) => {
    try {
      const term = String(req.query.q || '').trim();
      if (term.length < 2) return res.json({ members: [] });
      const result = await pool.query(
        `SELECT user_id, membership_id, full_name, membership_category, state, lga
         FROM public.member_profiles
         WHERE user_id <> $1
           AND (full_name ILIKE $2 OR membership_id ILIKE $2)
         ORDER BY full_name LIMIT 25`,
        [getUserId(req), '%' + term.replace(/[\\%_]/g, '\\$&') + '%']
      );
      res.json({ members: result.rows });
    } catch (error) {
      console.error('Member search:', error);
      res.status(500).json({ error: 'Could not search members' });
    }
  });

  router.get('/friends', async (req, res) => {
    try {
      const id = getUserId(req);
      const [friends, incoming, outgoing] = await Promise.all([
        pool.query(`SELECT p.user_id, p.membership_id, p.full_name, p.membership_category, p.state, p.lga
          FROM member_friendships f JOIN public.member_profiles p ON p.user_id=f.friend_user_id
          WHERE f.user_id=$1 ORDER BY p.full_name`, [id]),
        pool.query(`SELECT r.id, r.requester_id AS user_id, p.membership_id, p.full_name,
          p.membership_category, p.state, p.lga, r.created_at
          FROM member_friend_requests r JOIN public.member_profiles p ON p.user_id=r.requester_id
          WHERE r.recipient_id=$1 AND r.status='pending' ORDER BY r.created_at DESC`, [id]),
        pool.query(`SELECT r.id, r.recipient_id AS user_id, p.membership_id, p.full_name,
          p.membership_category, p.state, p.lga, r.created_at
          FROM member_friend_requests r JOIN public.member_profiles p ON p.user_id=r.recipient_id
          WHERE r.requester_id=$1 AND r.status='pending' ORDER BY r.created_at DESC`, [id])
      ]);
      res.json({ friends: friends.rows, incoming: incoming.rows, outgoing: outgoing.rows });
    } catch (error) {
      console.error('Friend list:', error);
      res.status(500).json({ error: 'Could not load friends' });
    }
  });

  router.post('/friends/requests', async (req, res) => {
    const from = getUserId(req);
    const to = String(req.body?.recipientId || '').trim();
    if (!to || to === from) return res.status(400).json({ error: 'Choose another member' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const exists = await client.query('SELECT 1 FROM public.member_profiles WHERE user_id=$1', [to]);
      if (!exists.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'Member not found'}); }
      const friendship = await client.query('SELECT 1 FROM member_friendships WHERE user_id=$1 AND friend_user_id=$2', [from,to]);
      if (friendship.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({error:'You are already friends'}); }
      const pending = await client.query(`SELECT id, requester_id, recipient_id FROM member_friend_requests
        WHERE status='pending' AND ((requester_id=$1 AND recipient_id=$2) OR (requester_id=$2 AND recipient_id=$1)) LIMIT 1`, [from,to]);
      if (pending.rowCount) {
        await client.query('COMMIT');
        return res.json({success:true, message:'A friend request already exists', requestId:pending.rows[0].id});
      }
      const inserted = await client.query(`INSERT INTO member_friend_requests(requester_id,recipient_id)
        VALUES($1,$2) RETURNING id`, [from,to]);
      await client.query(
        `INSERT INTO notifications (user_id, title, message, notification_type, reference_id)
         VALUES ($1, 'New friend request', 'A Naija Poll Watch member sent you a friend request.', 'friend_request', $2)`,
        [to, inserted.rows[0].id]
      );
      await client.query('COMMIT');
      res.status(201).json({success:true, requestId:inserted.rows[0].id});
    } catch(error) {
      await client.query('ROLLBACK');
      console.error('Friend request:', error);
      res.status(500).json({error:'Could not send friend request'});
    } finally { client.release(); }
  });

  router.patch('/friends/requests/:id', async (req,res) => {
    const userId=getUserId(req);
    const action=String(req.body?.action||'');
    if(!['accept','decline','cancel'].includes(action)) return res.status(400).json({error:'Invalid request action'});
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      const result=await client.query(`SELECT * FROM member_friend_requests WHERE id=$1 AND status='pending' FOR UPDATE`,[req.params.id]);
      if(!result.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Pending request not found'});}
      const request=result.rows[0];
      if(action==='accept' && request.recipient_id===userId){
        await client.query(`UPDATE member_friend_requests SET status='accepted',updated_at=NOW() WHERE id=$1`,[request.id]);
        await client.query(`INSERT INTO member_friendships(user_id,friend_user_id) VALUES($1,$2),($2,$1) ON CONFLICT DO NOTHING`,[request.requester_id,request.recipient_id]);
      } else if(action==='decline' && request.recipient_id===userId){
        await client.query(`UPDATE member_friend_requests SET status='declined',updated_at=NOW() WHERE id=$1`,[request.id]);
      } else if(action==='cancel' && request.requester_id===userId){
        await client.query(`UPDATE member_friend_requests SET status='cancelled',updated_at=NOW() WHERE id=$1`,[request.id]);
      } else {
        await client.query('ROLLBACK'); return res.status(403).json({error:'You cannot perform this action'});
      }
      await client.query('COMMIT');
      res.json({success:true});
    } catch(error){await client.query('ROLLBACK');console.error('Friend request update:',error);res.status(500).json({error:'Could not update friend request'});}
    finally{client.release();}
  });

  // Start a private conversation using a real registered member ID.
  router.post('/conversations', async (req, res) => {
    const userId = getUserId(req);
    const participantInput = String(req.body?.participantId || '').trim();
    if (!userId || !participantInput) return res.status(400).json({ error: 'A valid participant is required' });
    try {
      // Accept either the internal user ID from member search or the public membership ID
      // entered manually in the messaging form.
      const member = await pool.query(
        `SELECT user_id FROM public.member_profiles
         WHERE user_id = $1 OR UPPER(membership_id) = UPPER($1)
         LIMIT 1`,
        [participantInput]
      );
      if(!member.rowCount) return res.status(404).json({error:'Member not found'});
      const otherUserId = String(member.rows[0].user_id);
      if (userId === otherUserId) return res.status(400).json({ error: 'You cannot start a conversation with yourself' });
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const existing = await client.query(`SELECT c.id FROM conversations c
          JOIN conversation_members a ON a.conversation_id=c.id
          JOIN conversation_members b ON b.conversation_id=c.id
          WHERE a.user_id=$1 AND b.user_id=$2
          AND (SELECT COUNT(*) FROM conversation_members m WHERE m.conversation_id=c.id)=2 LIMIT 1`,[userId,otherUserId]);
        if(existing.rows.length){await client.query('COMMIT');return res.json({conversationId:existing.rows[0].id});}
        const conversation=await client.query('INSERT INTO conversations DEFAULT VALUES RETURNING id');
        const conversationId=conversation.rows[0].id;
        await client.query('INSERT INTO conversation_members(conversation_id,user_id) VALUES($1,$2),($1,$3)',[conversationId,userId,otherUserId]);
        await client.query('COMMIT');res.status(201).json({conversationId});
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    }catch(error){console.error('Create conversation error:',error);res.status(500).json({error:'Could not create conversation'});}
  });

  // List conversations with the other participant's public profile.
  router.get('/conversations', async (req, res) => {
    try {
      const userId=getUserId(req);
      const result=await pool.query(`SELECT c.id,c.created_at,c.updated_at,
        COALESCE(p.full_name,'Naija Poll Watch member') AS other_member_name,
        other.user_id AS other_user_id,
        p.membership_id AS other_membership_id,
        m.body AS last_message,m.created_at AS last_message_at
        FROM conversation_members cm JOIN conversations c ON c.id=cm.conversation_id
        LEFT JOIN conversation_members other ON other.conversation_id=c.id AND other.user_id<>cm.user_id
        LEFT JOIN public.member_profiles p ON p.user_id=other.user_id
        LEFT JOIN LATERAL (SELECT body,created_at FROM messages WHERE conversation_id=c.id AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1) m ON TRUE
        WHERE cm.user_id=$1 ORDER BY COALESCE(m.created_at,c.created_at) DESC`,[userId]);
      res.json({ conversations: result.rows, currentUserId: userId });
    }catch(error){console.error('List conversations error:',error);res.status(500).json({error:'Could not load conversations'});}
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

        // Notify the other participant(s) without exposing private message text.
        await client.query(
          `INSERT INTO notifications (user_id, title, message, notification_type, reference_id)
           SELECT user_id, 'New private message', 'You received a new private message.',
                  'message', $1
           FROM conversation_members
           WHERE conversation_id = $1 AND user_id <> $2`,
          [conversationId, userId]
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
