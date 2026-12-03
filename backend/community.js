const express = require('express');

function createCommunityRouter(pool, authenticate, getUserId) {
  if (!pool || !authenticate || !getUserId) {
    throw new Error('Community requires database and authentication');
  }

  const router = express.Router();
  router.use(authenticate);

  router.post('/posts', async (req, res) => {
    const userId = getUserId(req);
    const content = typeof req.body?.content === 'string'
      ? req.body.content.trim() : '';

    if (!content || content.length > 5000) {
      return res.status(400).json({ error: 'Post must contain 1–5000 characters' });
    }

    try {
      const result = await pool.query(
        `INSERT INTO community_posts (user_id, content)
         VALUES ($1, $2)
         RETURNING id, user_id, content, created_at`,
        [userId, content]
      );

      res.status(201).json({ post: result.rows[0] });
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: 'Could not publish post' });
    }
  });

  router.get('/posts', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT p.id, p.user_id, p.content, p.created_at,
          (SELECT COUNT(*) FROM community_likes l
           WHERE l.post_id = p.id) AS likes,
          (SELECT COUNT(*) FROM community_comments c
           WHERE c.post_id = p.id AND c.deleted_at IS NULL) AS comments,
          EXISTS (
            SELECT 1 FROM community_likes l
            WHERE l.post_id = p.id AND l.user_id = $1
          ) AS liked_by_me
         FROM community_posts p
         WHERE p.deleted_at IS NULL
         ORDER BY p.created_at DESC
         LIMIT 50`,
        [getUserId(req)]
      );

      res.json({ posts: result.rows });
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: 'Could not load community feed' });
    }
  });

  router.post('/posts/:id/comments', async (req, res) => {
    const content = typeof req.body?.content === 'string'
      ? req.body.content.trim() : '';

    if (!content || content.length > 2000) {
      return res.status(400).json({ error: 'Comment must contain 1–2000 characters' });
    }

    try {
      const post = await pool.query(
        'SELECT id FROM community_posts WHERE id = $1 AND deleted_at IS NULL',
        [req.params.id]
      );

      if (!post.rowCount) {
        return res.status(404).json({ error: 'Post not found' });
      }

      const result = await pool.query(
        `INSERT INTO community_comments (post_id, user_id, content)
         VALUES ($1, $2, $3)
         RETURNING id, post_id, user_id, content, created_at`,
        [req.params.id, getUserId(req), content]
      );

      res.status(201).json({ comment: result.rows[0] });
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: 'Could not add comment' });
    }
  });

  router.get('/posts/:id/comments', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, user_id, content, created_at
         FROM community_comments
         WHERE post_id = $1 AND deleted_at IS NULL
         ORDER BY created_at ASC
         LIMIT 200`,
        [req.params.id]
      );

      res.json({ comments: result.rows });
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: 'Could not load comments' });
    }
  });

  router.post('/posts/:id/like', async (req, res) => {
    try {
      const post = await pool.query(
        'SELECT id FROM community_posts WHERE id = $1 AND deleted_at IS NULL',
        [req.params.id]
      );

      if (!post.rowCount) {
        return res.status(404).json({ error: 'Post not found' });
      }

      const result = await pool.query(
        `DELETE FROM community_likes
         WHERE post_id = $1 AND user_id = $2
         RETURNING post_id`,
        [req.params.id, getUserId(req)]
      );

      let liked = false;

      if (!result.rowCount) {
        await pool.query(
          `INSERT INTO community_likes (post_id, user_id)
           VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [req.params.id, getUserId(req)]
        );
        liked = true;
      }

      res.json({ success: true, liked });
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: 'Could not update like' });
    }
  });

  return router;
}

module.exports = createCommunityRouter;
