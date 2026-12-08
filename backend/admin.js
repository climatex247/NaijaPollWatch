const express = require('express');

function createAdminRouter(pool, authenticate, getUserId) {
  if (!pool || !authenticate || !getUserId) {
    throw new Error('Admin module requires database and authentication');
  }

  const router = express.Router();
  router.use(authenticate);

  async function requireAdmin(req, res, next) {
    try {
      const result = await pool.query(
        `SELECT role FROM admin_roles WHERE user_id = $1`,
        [getUserId(req)]
      );

      if (!result.rowCount) {
        return res.status(403).json({ error: 'Administrator access required' });
      }

      req.adminRole = result.rows[0].role;
      next();
    } catch (error) {
      console.error('Admin authorization:', error);
      res.status(500).json({ error: 'Could not verify administrator access' });
    }
  }

  router.use(requireAdmin);

  router.post('/referral-link', async (req, res) => {
    try {
      const wallet = require('./referral-wallet')(pool);
      const code = await wallet.ensureReferralCode(String(getUserId(req)));
      const base = (process.env.FRONTEND_URL || process.env.APP_URL ||
        `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
      res.json({
        success: true,
        referral_code: code,
        referral_link: `${base}/register?ref=${encodeURIComponent(code)}`
      });
    } catch (error) {
      console.error('Founder invitation link:', error);
      res.status(500).json({ success: false, error: 'Could not create invitation link' });
    }
  });

  router.get('/referrals', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, referrer_id, referred_user_id, referral_code, status, created_at
         FROM referrals ORDER BY created_at DESC LIMIT 500`
      );
      res.json({ success: true, referrals: result.rows });
    } catch (error) {
      console.error('Admin referrals:', error);
      res.status(500).json({ success: false, error: 'Could not load referrals' });
    }
  });


  // Founder-only registered member directory. Sensitive personal details are
  // never exposed to ordinary members or non-founder administrators.
  async function requireFounder(req, res, next) {
    if (req.adminRole !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Founder access is required to view registered member information.'
      });
    }
    next();
  }

  async function ensureObserverReviewTable() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.observer_reviews (
        user_id TEXT PRIMARY KEY,
        review_status VARCHAR(30) NOT NULL DEFAULT 'pending',
        review_notes TEXT,
        reviewed_by TEXT,
        reviewed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT observer_review_status_check CHECK (review_status IN ('pending','approved','rejected','needs_information'))
      )
    `);
  }

  router.get('/observers/reviews', requireFounder, async (req, res) => {
    try {
      await ensureObserverReviewTable();
      const result = await pool.query(`
        SELECT mp.user_id, mp.membership_id, mp.full_name, mp.phone, mp.membership_category,
               mp.state, mp.lga, mp.ward, mp.polling_unit, mp.created_at AS registered_at,
               COALESCE(u.email, '') AS email, COALESCE(u.\"emailVerified\", FALSE) AS email_verified,
               COALESCE(r.review_status, 'pending') AS review_status, r.review_notes, r.reviewed_at
        FROM public.member_profiles mp
        LEFT JOIN neon_auth.\"user\" u ON u.id::text = mp.user_id
        LEFT JOIN public.observer_reviews r ON r.user_id = mp.user_id
        WHERE mp.membership_category = 'Election Observer'
        ORDER BY mp.created_at DESC LIMIT 500
      `);
      res.json({ success: true, observers: result.rows });
    } catch (error) {
      console.error('Founder observer review queue:', error.message);
      res.status(500).json({ success: false, message: 'Could not load observer applications.' });
    }
  });

  router.patch('/observers/reviews/:userId', requireFounder, async (req, res) => {
    const status = String(req.body?.status || '');
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 3000) : null;
    if (!['approved','rejected','needs_information','pending'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid review decision.' });
    }
    try {
      await ensureObserverReviewTable();
      const member = await pool.query(`SELECT user_id FROM public.member_profiles WHERE user_id = $1 AND membership_category = 'Election Observer'`, [req.params.userId]);
      if (!member.rowCount) return res.status(404).json({ success: false, message: 'Observer application not found.' });
      const result = await pool.query(`
        INSERT INTO public.observer_reviews (user_id, review_status, review_notes, reviewed_by, reviewed_at, updated_at)
        VALUES ($1,$2,$3,$4,NOW(),NOW())
        ON CONFLICT (user_id) DO UPDATE SET review_status=EXCLUDED.review_status, review_notes=EXCLUDED.review_notes, reviewed_by=EXCLUDED.reviewed_by, reviewed_at=NOW(), updated_at=NOW()
        RETURNING user_id, review_status, review_notes, reviewed_at
      `, [req.params.userId, status, notes, String(getUserId(req))]);
      await pool.query(`INSERT INTO admin_audit_log (admin_id, action, target_type, target_id, details) VALUES ($1,'review_observer_application','observer_application',$2,$3)`, [getUserId(req), req.params.userId, JSON.stringify({status})]);
      res.json({ success: true, review: result.rows[0] });
    } catch (error) {
      console.error('Founder observer review decision:', error.message);
      res.status(500).json({ success: false, message: 'Could not save observer review decision.' });
    }
  });
  router.get('/members/stats', requireFounder, async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE u."emailVerified" = TRUE)::int AS active,
           COUNT(*) FILTER (WHERE COALESCE(u."emailVerified", FALSE) = FALSE)::int AS pending,
           0::int AS suspended
         FROM public.member_profiles mp
         LEFT JOIN neon_auth."user" u ON u.id::text = mp.user_id`
      );
      res.json({ success: true, stats: result.rows[0] });
    } catch (error) {
      console.error('Founder member statistics:', error.message);
      res.status(500).json({ success: false, message: 'Could not load member statistics.' });
    }
  });

  router.get('/members', requireFounder, async (req, res) => {
    try {
      const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
      const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
      const offset = (page - 1) * limit;
      const conditions = [];
      const values = [];
      const add = (column, value) => {
        values.push(value);
        conditions.push(column + ' ILIKE $' + values.length);
      };

      const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 120) : '';
      if (search) {
        values.push('%' + search + '%');
        const p = '$' + values.length;
        conditions.push('(mp.full_name ILIKE ' + p + ' OR mp.membership_id ILIKE ' + p + ' OR mp.phone ILIKE ' + p + ' OR u.email ILIKE ' + p + ')');
      }
      const category = typeof req.query.category === 'string' ? req.query.category.trim().slice(0, 80) : '';
      if (category) add('mp.membership_category', category);
      const state = typeof req.query.state === 'string' ? req.query.state.trim().slice(0, 80) : '';
      if (state) add('mp.state', state);

      const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
      const countResult = await pool.query(
        'SELECT COUNT(*)::int AS total FROM public.member_profiles mp LEFT JOIN neon_auth."user" u ON u.id::text = mp.user_id ' + where,
        values
      );
      const pageValues = [...values, limit, offset];
      const result = await pool.query(
        `SELECT mp.user_id, mp.membership_id, mp.full_name, mp.phone,
                mp.membership_category, mp.state, mp.lga, mp.ward,
                mp.polling_unit, mp.created_at AS registered_at,
                COALESCE(u.email, '') AS email,
                COALESCE(u."emailVerified", FALSE) AS email_verified
         FROM public.member_profiles mp
         LEFT JOIN neon_auth."user" u ON u.id::text = mp.user_id
         ${where}
         ORDER BY mp.created_at DESC
         LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
        pageValues
      );
      const total = Number(countResult.rows[0]?.total || 0);
      res.json({
        success: true,
        members: result.rows,
        pagination: { page, limit, total, pages: Math.ceil(total / limit) }
      });
    } catch (error) {
      console.error('Founder registered member directory:', error.message);
      res.status(500).json({ success: false, message: 'Could not load registered members.' });
    }
  });

  router.get('/dashboard', async (req, res) => {
    try {
      const queries = await Promise.all([
        pool.query('SELECT COUNT(*)::int AS total FROM referrals'),
        pool.query('SELECT COUNT(*)::int AS total FROM member_feedback'),
        pool.query('SELECT COUNT(*)::int AS total FROM community_posts WHERE deleted_at IS NULL'),
        pool.query("SELECT COUNT(*)::int AS total FROM election_reports WHERE status = 'submitted'"),
        pool.query("SELECT COUNT(*)::int AS total FROM election_reports WHERE status = 'under_review'"),
        pool.query("SELECT COUNT(*)::int AS total FROM reward_redemptions WHERE status = 'pending'"),
        pool.query("SELECT COUNT(*)::int AS total FROM content_moderation WHERE status = 'pending'")
      ]);
      res.json({
        dashboard: {
          referrals: queries[0].rows[0].total,
          feedback: queries[1].rows[0].total,
          communityPosts: queries[2].rows[0].total,
          newElectionReports: queries[3].rows[0].total,
          reportsUnderReview: queries[4].rows[0].total,
          pendingRedemptions: queries[5].rows[0].total,
          moderationQueue: queries[6].rows[0].total
        }
      });
    } catch (error) {
      console.error('Admin dashboard:', error);
      res.status(500).json({ error: 'Could not load dashboard' });
    }
  });

  router.get('/election-reports', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, report_reference, election_type, state, lga,
                incident_category, status, created_at
         FROM election_reports
         ORDER BY created_at DESC LIMIT 100`
      );

      res.json({ reports: result.rows });
    } catch (error) {
      res.status(500).json({ error: 'Could not load election reports' });
    }
  });

  router.patch('/election-reports/:id/status', async (req, res) => {
    const allowed = ['under_review', 'verified', 'rejected', 'resolved'];
    const { status, notes } = req.body || {};

    if (!allowed.includes(status)) {
      return res.status(400).json({ error: 'Invalid report status' });
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const updated = await client.query(
        `UPDATE election_reports
         SET status = $1, admin_notes = $2, updated_at = NOW()
         WHERE id = $3
         RETURNING id, user_id, report_reference, status`,
        [status, typeof notes === 'string' ? notes.slice(0, 5000) : null, req.params.id]
      );

      if (!updated.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Report not found' });
      }

      const report = updated.rows[0];

      await client.query(
        `INSERT INTO admin_audit_log
         (admin_id, action, target_type, target_id, details)
         VALUES ($1, 'update_election_report', 'election_report', $2, $3)`,
        [getUserId(req), report.id, JSON.stringify({ status })]
      );

      await client.query(
        `INSERT INTO notifications
         (user_id, title, message, notification_type, reference_id)
         VALUES ($1, $2, $3, 'election_report', $4)`,
        [
          report.user_id,
          'Election report updated',
          `Your report ${report.report_reference} is now ${status.replace('_', ' ')}.`,
          report.report_reference
        ]
      );

      await client.query('COMMIT');
      res.json({ success: true, report });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Report status update:', error);
      res.status(500).json({ error: 'Could not update report' });
    } finally {
      client.release();
    }
  });

  router.get('/feedback', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, user_id, category, subject, message, status, created_at
         FROM member_feedback
         ORDER BY created_at DESC LIMIT 100`
      );

      res.json({ feedback: result.rows });
    } catch (error) {
      res.status(500).json({ error: 'Could not load feedback' });
    }
  });

  router.patch('/feedback/:id', async (req, res) => {
    const { status, response } = req.body || {};
    const allowed = ['reviewing', 'responded', 'closed'];

    if (!allowed.includes(status)) {
      return res.status(400).json({ error: 'Invalid feedback status' });
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const updated = await client.query(
        `UPDATE member_feedback
         SET status = $1, admin_response = $2, updated_at = NOW()
         WHERE id = $3
         RETURNING id, user_id, subject`,
        [status, typeof response === 'string' ? response.slice(0, 5000) : null, req.params.id]
      );

      if (!updated.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Feedback not found' });
      }

      const item = updated.rows[0];

      await client.query(
        `INSERT INTO notifications
         (user_id, title, message, notification_type, reference_id)
         VALUES ($1, 'Feedback update', $2, 'feedback', $3)`,
        [item.user_id, `Your feedback "${item.subject}" has been updated.`, item.id]
      );

      await client.query(
        `INSERT INTO admin_audit_log
         (admin_id, action, target_type, target_id, details)
         VALUES ($1, 'update_feedback', 'feedback', $2, $3)`,
        [getUserId(req), item.id, JSON.stringify({ status })]
      );

      await client.query('COMMIT');
      res.json({ success: true });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Feedback update:', error);
      res.status(500).json({ error: 'Could not update feedback' });
    } finally {
      client.release();
    }
  });


  // ============================================================
  // Financial administration is restricted to admin and super_admin.
  router.use(['/reward-rates', '/redemptions'], (req, res, next) => {
    if (!['admin', 'super_admin'].includes(req.adminRole)) {
      return res.status(403).json({
        success: false,
        message: 'Administrator privileges are insufficient for reward management.'
      });
    }
    next();
  });

  // REWARD RATE MANAGEMENT
  // ============================================================

  router.get('/reward-rates', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, reward_type, points_required, reward_value,
                active, updated_at
         FROM reward_rates
         ORDER BY reward_type, points_required, updated_at DESC`
      );

      res.json({ success: true, rates: result.rows });
    } catch (error) {
      console.error('Admin reward rates:', error);
      res.status(500).json({
        success: false,
        message: 'Could not load reward rates.'
      });
    }
  });

  router.post('/reward-rates', async (req, res) => {
    const body = req.body || {};
    const rewardType = body.reward_type;
    const points = Number(body.points_required);
    const value = Number(body.reward_value);

    if (
      !['airtime', 'data', 'bank'].includes(rewardType) ||
      !Number.isSafeInteger(points) ||
      points <= 0 ||
      !Number.isFinite(value) ||
      value <= 0 ||
      value > 100000000
    ) {
      return res.status(400).json({
        success: false,
        message: 'Provide a valid reward type, positive whole-number points and positive reward value.'
      });
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const result = await client.query(
        `INSERT INTO reward_rates
           (reward_type, points_required, reward_value, active, updated_at)
         VALUES ($1, $2, $3, TRUE, NOW())
         RETURNING id, reward_type, points_required, reward_value,
                   active, updated_at`,
        [rewardType, points, value]
      );

      const rate = result.rows[0];

      await client.query(
        `INSERT INTO admin_audit_log
           (admin_id, action, target_type, target_id, details, ip_address)
         VALUES ($1, 'reward_rate.created', 'reward_rate', $2, $3::jsonb, $4)`,
        [
          String(getUserId(req)),
          rate.id,
          JSON.stringify({
            reward_type: rewardType,
            points_required: points,
            reward_value: value
          }),
          req.ip || null
        ]
      );

      await client.query('COMMIT');

      res.status(201).json({
        success: true,
        message: 'Reward rate created.',
        rate
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Create reward rate:', error);

      res.status(500).json({
        success: false,
        message: 'Could not create reward rate.'
      });
    } finally {
      client.release();
    }
  });

  router.patch('/reward-rates/:id', async (req, res) => {
    const body = req.body || {};
    const hasPoints = Object.prototype.hasOwnProperty.call(body, 'points_required');
    const hasValue = Object.prototype.hasOwnProperty.call(body, 'reward_value');
    const hasActive = Object.prototype.hasOwnProperty.call(body, 'active');

    if (!hasPoints && !hasValue && !hasActive) {
      return res.status(400).json({
        success: false,
        message: 'Supply points_required, reward_value or active.'
      });
    }

    if (
      hasPoints &&
      (!Number.isSafeInteger(Number(body.points_required)) ||
       Number(body.points_required) <= 0)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Points required must be a positive whole number.'
      });
    }

    if (
      hasValue &&
      (!Number.isFinite(Number(body.reward_value)) ||
       Number(body.reward_value) <= 0 ||
       Number(body.reward_value) > 100000000)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Reward value must be positive and valid.'
      });
    }

    if (hasActive && typeof body.active !== 'boolean') {
      return res.status(400).json({
        success: false,
        message: 'Active must be true or false.'
      });
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const updated = await client.query(
        `UPDATE reward_rates
         SET points_required = CASE WHEN $2 THEN $3 ELSE points_required END,
             reward_value = CASE WHEN $4 THEN $5 ELSE reward_value END,
             active = CASE WHEN $6 THEN $7 ELSE active END,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, reward_type, points_required, reward_value,
                   active, updated_at`,
        [
          req.params.id,
          hasPoints,
          hasPoints ? Number(body.points_required) : null,
          hasValue,
          hasValue ? Number(body.reward_value) : null,
          hasActive,
          hasActive ? body.active : null
        ]
      );

      if (!updated.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({
          success: false,
          message: 'Reward rate not found.'
        });
      }

      const rate = updated.rows[0];

      await client.query(
        `INSERT INTO admin_audit_log
           (admin_id, action, target_type, target_id, details, ip_address)
         VALUES ($1, 'reward_rate.updated', 'reward_rate', $2, $3::jsonb, $4)`,
        [
          String(getUserId(req)),
          rate.id,
          JSON.stringify({
            points_required: rate.points_required,
            reward_value: rate.reward_value,
            active: rate.active
          }),
          req.ip || null
        ]
      );

      await client.query('COMMIT');

      res.json({
        success: true,
        message: 'Reward rate updated.',
        rate
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Update reward rate:', error);

      res.status(500).json({
        success: false,
        message: 'Could not update reward rate.'
      });
    } finally {
      client.release();
    }
  });

  // ============================================================
  // REDEMPTION QUEUE
  // ============================================================

  router.get('/redemptions', async (req, res) => {
    try {
      const allowedStatuses = [
        'pending', 'processing', 'completed', 'failed', 'reversed'
      ];

      const status = req.query.status;

      if (status && !allowedStatuses.includes(status)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid redemption status.'
        });
      }

      const values = [];
      let where = '';

      if (status) {
        values.push(status);
        where = 'WHERE rr.status = $1';
      }

      const result = await pool.query(
        `SELECT rr.id, rr.user_id, rr.reward_type,
                rr.points_spent, rr.reward_value,
                rr.recipient_details, rr.status,
                rr.provider_reference, rr.created_at, rr.updated_at,
                COALESCE(mp.full_name, 'Member') AS member_name
         FROM reward_redemptions rr
         LEFT JOIN public.member_profiles mp
           ON mp.user_id = rr.user_id
         ${where}
         ORDER BY rr.created_at DESC
         LIMIT 200`,
        values
      );

      res.json({
        success: true,
        redemptions: result.rows
      });
    } catch (error) {
      console.error('Admin redemption queue:', error);

      res.status(500).json({
        success: false,
        message: 'Could not load redemption requests.'
      });
    }
  });

  // Status transitions:
  // pending -> processing
  // pending -> failed
  // processing -> completed
  // processing -> failed
  //
  // Failed requests receive one wallet reversal.

  router.patch('/redemptions/:id/status', async (req, res) => {
    const body = req.body || {};
    const newStatus = body.status;

    if (!['processing', 'completed', 'failed'].includes(newStatus)) {
      return res.status(400).json({
        success: false,
        message: 'Status must be processing, completed or failed.'
      });
    }

    const providerReference =
      typeof body.provider_reference === 'string'
        ? body.provider_reference.trim().slice(0, 200)
        : null;

    const adminNotes =
      typeof body.notes === 'string'
        ? body.notes.trim().slice(0, 2000)
        : '';

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const locked = await client.query(
        `SELECT id, user_id, reward_type, points_spent,
                reward_value, status
         FROM reward_redemptions
         WHERE id = $1
         FOR UPDATE`,
        [req.params.id]
      );

      if (!locked.rowCount) {
        await client.query('ROLLBACK');

        return res.status(404).json({
          success: false,
          message: 'Redemption request not found.'
        });
      }

      const redemption = locked.rows[0];

      const validTransition =
        (redemption.status === 'pending' &&
          ['processing', 'failed'].includes(newStatus)) ||
        (redemption.status === 'processing' &&
          ['completed', 'failed'].includes(newStatus));

      if (!validTransition) {
        await client.query('ROLLBACK');

        return res.status(409).json({
          success: false,
          message: `Cannot change redemption from ${redemption.status} to ${newStatus}.`
        });
      }

      if (newStatus === 'completed' && !providerReference) {
        await client.query('ROLLBACK');

        return res.status(400).json({
          success: false,
          message: 'A provider reference is required to mark a reward completed.'
        });
      }

      const updated = await client.query(
        `UPDATE reward_redemptions
         SET status = $2,
             provider_reference = CASE
               WHEN $3::text IS NOT NULL THEN $3
               ELSE provider_reference
             END,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, user_id, reward_type, points_spent,
                   reward_value, status, provider_reference, updated_at`,
        [redemption.id, newStatus, providerReference]
      );

      // Rejection/failure refunds the original points.
      // The unique reference prevents duplicate refund entries.
      if (newStatus === 'failed') {
        await client.query(
          `INSERT INTO wallet_transactions
             (user_id, points, transaction_type, reason,
              reference_id, description)
           VALUES ($1, $2, 'reversal', 'redemption_refund', $3, $4)
           ON CONFLICT (reference_id) DO NOTHING`,
          [
            redemption.user_id,
            redemption.points_spent,
            `reversal:${redemption.id}`,
            `Refund for failed reward redemption ${redemption.id}`
          ]
        );
      }

      const title =
        newStatus === 'processing'
          ? 'Reward request approved'
          : newStatus === 'completed'
            ? 'Reward completed'
            : 'Reward request rejected';

      const message =
        newStatus === 'processing'
          ? 'Your reward request has been approved and is being processed.'
          : newStatus === 'completed'
            ? 'Your reward request has been marked as completed.'
            : `Your reward request was rejected. ${redemption.points_spent} points have been returned to your wallet.${adminNotes ? ' Note: ' + adminNotes : ''}`;

      await client.query(
        `INSERT INTO notifications
           (user_id, title, message, notification_type, reference_id)
         VALUES ($1, $2, $3, 'reward_redemption', $4)`,
        [
          redemption.user_id,
          title,
          message,
          redemption.id
        ]
      );

      await client.query(
        `INSERT INTO admin_audit_log
           (admin_id, action, target_type, target_id, details, ip_address)
         VALUES ($1, $2, 'reward_redemption', $3, $4::jsonb, $5)`,
        [
          String(getUserId(req)),
          `redemption.${newStatus}`,
          redemption.id,
          JSON.stringify({
            previous_status: redemption.status,
            new_status: newStatus,
            points_refunded: newStatus === 'failed'
              ? Number(redemption.points_spent)
              : 0,
            provider_reference: providerReference,
            notes: adminNotes
          }),
          req.ip || null
        ]
      );

      await client.query('COMMIT');

      res.json({
        success: true,
        message: newStatus === 'failed'
          ? 'Redemption rejected and points refunded.'
          : `Redemption marked ${newStatus}.`,
        redemption: updated.rows[0]
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Admin redemption status update:', error);

      res.status(500).json({
        success: false,
        message: 'Could not update redemption request.'
      });
    } finally {
      client.release();
    }
  });


  // Combined GPS map data: legacy reports, incidents and polling-unit observations.
  router.get('/geographic/reports', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT * FROM (
          SELECT
            id::text AS id,
            report_reference AS reference,
            report_reference,
            state,
            lga AS local_government,
            lga,
            ward,
            polling_unit,
            election_type,
            incident_category AS category,
            incident_category,
            CASE status
              WHEN 'submitted' THEN 'pending'
              WHEN 'under_review' THEN 'reviewing'
              ELSE status
            END AS status,
            latitude,
            longitude,
            created_at,
            'legacy_report'::text AS record_type
          FROM election_reports
          WHERE latitude IS NOT NULL AND longitude IS NOT NULL

          UNION ALL

          SELECT
            id::text,
            incident_reference AS reference,
            incident_reference AS report_reference,
            state_code AS state,
            lga_code AS local_government,
            lga_code AS lga,
            ward_code AS ward,
            polling_unit_code AS polling_unit,
            NULL::text AS election_type,
            incident_type AS category,
            incident_type AS incident_category,
            CASE status
              WHEN 'submitted' THEN 'pending'
              WHEN 'under_review' THEN 'reviewing'
              ELSE status
            END AS status,
            latitude,
            longitude,
            created_at,
            'incident'::text AS record_type
          FROM election_incidents
          WHERE latitude IS NOT NULL AND longitude IS NOT NULL

          UNION ALL

          SELECT
            id::text,
            observation_reference AS reference,
            observation_reference AS report_reference,
            state_code AS state,
            lga_code AS local_government,
            lga_code AS lga,
            ward_code AS ward,
            polling_unit_code AS polling_unit,
            NULL::text AS election_type,
            observation_type AS category,
            observation_type AS incident_category,
            CASE status
              WHEN 'submitted' THEN 'pending'
              WHEN 'under_review' THEN 'reviewing'
              ELSE status
            END AS status,
            latitude,
            longitude,
            created_at,
            'observation'::text AS record_type
          FROM polling_unit_observations
          WHERE latitude IS NOT NULL AND longitude IS NOT NULL
        ) gps_reports
        ORDER BY created_at DESC
        LIMIT 3000`
      );

      res.json({
        success: true,
        count: result.rows.length,
        reports: result.rows
      });
    } catch (error) {
      console.error('Admin geographic reports:', error.message);
      res.status(500).json({
        success: false,
        error: 'Could not load geographic election reports'
      });
    }
  });

  return router;
}

module.exports = createAdminRouter;
 + values.length));
      };

      if (req.query.search) {
        const term = '%' + String(req.query.search).trim().slice(0, 120) + '%';
        values.push(term);
        const n = values.length;
        conditions.push(`(mp.full_name ILIKE ${n} OR COALESCE(u.email,'') ILIKE ${n}
          OR mp.phone ILIKE ${n} OR mp.membership_id ILIKE ${n}
          OR mp.state ILIKE ${n} OR mp.lga ILIKE ${n} OR mp.ward ILIKE ${n})`);
      }
      if (req.query.status === 'active') {
        conditions.push('u."emailVerified" = TRUE');
      } else if (req.query.status === 'pending') {
        conditions.push('COALESCE(u."emailVerified", FALSE) = FALSE');
      }
      if (req.query.role) {
        add('mp.membership_category = ?', String(req.query.role).slice(0, 40));
      }

      const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
      const count = await pool.query(
        `SELECT COUNT(*)::int AS total
         FROM public.member_profiles mp
         LEFT JOIN neon_auth."user" u ON u.id::text = mp.user_id
         ${where}`,
        values
      );
      const rows = await pool.query(
        `SELECT mp.user_id AS id, mp.membership_id AS membership_number,
                mp.full_name AS name, mp.phone, mp.membership_category AS role,
                mp.state, mp.lga AS local_government, mp.ward, mp.polling_unit,
                mp.state_code, mp.lga_code, mp.ward_code, mp.polling_unit_code,
                COALESCE(u.email, '') AS email,
                COALESCE(u."emailVerified", FALSE) AS email_verified,
                CASE WHEN COALESCE(u."emailVerified", FALSE) THEN 'active' ELSE 'pending' END AS status,
                mp.created_at, mp.updated_at
         FROM public.member_profiles mp
         LEFT JOIN neon_auth."user" u ON u.id::text = mp.user_id
         ${where}
         ORDER BY mp.created_at DESC
         LIMIT ${values.length + 1} OFFSET ${values.length + 2}`,
        [...values, limit, offset]
      );
      const total = count.rows[0].total;
      res.json({
        success: true,
        members: rows.rows,
        pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
      });
    } catch (error) {
      console.error('Founder member directory:', error.message);
      res.status(500).json({ success: false, message: 'Could not load registered members.' });
    }
  });

  router.get('/dashboard', async (req, res) => {
    try {
      const queries = await Promise.all([
        pool.query('SELECT COUNT(*)::int AS total FROM referrals'),
        pool.query('SELECT COUNT(*)::int AS total FROM member_feedback'),
        pool.query('SELECT COUNT(*)::int AS total FROM community_posts WHERE deleted_at IS NULL'),
        pool.query("SELECT COUNT(*)::int AS total FROM election_reports WHERE status = 'submitted'"),
        pool.query("SELECT COUNT(*)::int AS total FROM election_reports WHERE status = 'under_review'"),
        pool.query("SELECT COUNT(*)::int AS total FROM reward_redemptions WHERE status = 'pending'"),
        pool.query("SELECT COUNT(*)::int AS total FROM content_moderation WHERE status = 'pending'")
      ]);

      res.json({
        dashboard: {
          referrals: queries[0].rows[0].total,
          feedback: queries[1].rows[0].total,
          communityPosts: queries[2].rows[0].total,
          newElectionReports: queries[3].rows[0].total,
          reportsUnderReview: queries[4].rows[0].total,
          pendingRedemptions: queries[5].rows[0].total,
          moderationQueue: queries[6].rows[0].total
        }
      });
    } catch (error) {
      console.error('Admin dashboard:', error);
      res.status(500).json({ error: 'Could not load dashboard' });
    }
  });

  router.get('/election-reports', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, report_reference, election_type, state, lga,
                incident_category, status, created_at
         FROM election_reports
         ORDER BY created_at DESC LIMIT 100`
      );

      res.json({ reports: result.rows });
    } catch (error) {
      res.status(500).json({ error: 'Could not load election reports' });
    }
  });

  router.patch('/election-reports/:id/status', async (req, res) => {
    const allowed = ['under_review', 'verified', 'rejected', 'resolved'];
    const { status, notes } = req.body || {};

    if (!allowed.includes(status)) {
      return res.status(400).json({ error: 'Invalid report status' });
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const updated = await client.query(
        `UPDATE election_reports
         SET status = $1, admin_notes = $2, updated_at = NOW()
         WHERE id = $3
         RETURNING id, user_id, report_reference, status`,
        [status, typeof notes === 'string' ? notes.slice(0, 5000) : null, req.params.id]
      );

      if (!updated.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Report not found' });
      }

      const report = updated.rows[0];

      await client.query(
        `INSERT INTO admin_audit_log
         (admin_id, action, target_type, target_id, details)
         VALUES ($1, 'update_election_report', 'election_report', $2, $3)`,
        [getUserId(req), report.id, JSON.stringify({ status })]
      );

      await client.query(
        `INSERT INTO notifications
         (user_id, title, message, notification_type, reference_id)
         VALUES ($1, $2, $3, 'election_report', $4)`,
        [
          report.user_id,
          'Election report updated',
          `Your report ${report.report_reference} is now ${status.replace('_', ' ')}.`,
          report.report_reference
        ]
      );

      await client.query('COMMIT');
      res.json({ success: true, report });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Report status update:', error);
      res.status(500).json({ error: 'Could not update report' });
    } finally {
      client.release();
    }
  });

  router.get('/feedback', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, user_id, category, subject, message, status, created_at
         FROM member_feedback
         ORDER BY created_at DESC LIMIT 100`
      );

      res.json({ feedback: result.rows });
    } catch (error) {
      res.status(500).json({ error: 'Could not load feedback' });
    }
  });

  router.patch('/feedback/:id', async (req, res) => {
    const { status, response } = req.body || {};
    const allowed = ['reviewing', 'responded', 'closed'];

    if (!allowed.includes(status)) {
      return res.status(400).json({ error: 'Invalid feedback status' });
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const updated = await client.query(
        `UPDATE member_feedback
         SET status = $1, admin_response = $2, updated_at = NOW()
         WHERE id = $3
         RETURNING id, user_id, subject`,
        [status, typeof response === 'string' ? response.slice(0, 5000) : null, req.params.id]
      );

      if (!updated.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Feedback not found' });
      }

      const item = updated.rows[0];

      await client.query(
        `INSERT INTO notifications
         (user_id, title, message, notification_type, reference_id)
         VALUES ($1, 'Feedback update', $2, 'feedback', $3)`,
        [item.user_id, `Your feedback "${item.subject}" has been updated.`, item.id]
      );

      await client.query(
        `INSERT INTO admin_audit_log
         (admin_id, action, target_type, target_id, details)
         VALUES ($1, 'update_feedback', 'feedback', $2, $3)`,
        [getUserId(req), item.id, JSON.stringify({ status })]
      );

      await client.query('COMMIT');
      res.json({ success: true });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Feedback update:', error);
      res.status(500).json({ error: 'Could not update feedback' });
    } finally {
      client.release();
    }
  });


  // ============================================================
  // Financial administration is restricted to admin and super_admin.
  router.use(['/reward-rates', '/redemptions'], (req, res, next) => {
    if (!['admin', 'super_admin'].includes(req.adminRole)) {
      return res.status(403).json({
        success: false,
        message: 'Administrator privileges are insufficient for reward management.'
      });
    }
    next();
  });

  // REWARD RATE MANAGEMENT
  // ============================================================

  router.get('/reward-rates', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, reward_type, points_required, reward_value,
                active, updated_at
         FROM reward_rates
         ORDER BY reward_type, points_required, updated_at DESC`
      );

      res.json({ success: true, rates: result.rows });
    } catch (error) {
      console.error('Admin reward rates:', error);
      res.status(500).json({
        success: false,
        message: 'Could not load reward rates.'
      });
    }
  });

  router.post('/reward-rates', async (req, res) => {
    const body = req.body || {};
    const rewardType = body.reward_type;
    const points = Number(body.points_required);
    const value = Number(body.reward_value);

    if (
      !['airtime', 'data', 'bank'].includes(rewardType) ||
      !Number.isSafeInteger(points) ||
      points <= 0 ||
      !Number.isFinite(value) ||
      value <= 0 ||
      value > 100000000
    ) {
      return res.status(400).json({
        success: false,
        message: 'Provide a valid reward type, positive whole-number points and positive reward value.'
      });
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const result = await client.query(
        `INSERT INTO reward_rates
           (reward_type, points_required, reward_value, active, updated_at)
         VALUES ($1, $2, $3, TRUE, NOW())
         RETURNING id, reward_type, points_required, reward_value,
                   active, updated_at`,
        [rewardType, points, value]
      );

      const rate = result.rows[0];

      await client.query(
        `INSERT INTO admin_audit_log
           (admin_id, action, target_type, target_id, details, ip_address)
         VALUES ($1, 'reward_rate.created', 'reward_rate', $2, $3::jsonb, $4)`,
        [
          String(getUserId(req)),
          rate.id,
          JSON.stringify({
            reward_type: rewardType,
            points_required: points,
            reward_value: value
          }),
          req.ip || null
        ]
      );

      await client.query('COMMIT');

      res.status(201).json({
        success: true,
        message: 'Reward rate created.',
        rate
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Create reward rate:', error);

      res.status(500).json({
        success: false,
        message: 'Could not create reward rate.'
      });
    } finally {
      client.release();
    }
  });

  router.patch('/reward-rates/:id', async (req, res) => {
    const body = req.body || {};
    const hasPoints = Object.prototype.hasOwnProperty.call(body, 'points_required');
    const hasValue = Object.prototype.hasOwnProperty.call(body, 'reward_value');
    const hasActive = Object.prototype.hasOwnProperty.call(body, 'active');

    if (!hasPoints && !hasValue && !hasActive) {
      return res.status(400).json({
        success: false,
        message: 'Supply points_required, reward_value or active.'
      });
    }

    if (
      hasPoints &&
      (!Number.isSafeInteger(Number(body.points_required)) ||
       Number(body.points_required) <= 0)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Points required must be a positive whole number.'
      });
    }

    if (
      hasValue &&
      (!Number.isFinite(Number(body.reward_value)) ||
       Number(body.reward_value) <= 0 ||
       Number(body.reward_value) > 100000000)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Reward value must be positive and valid.'
      });
    }

    if (hasActive && typeof body.active !== 'boolean') {
      return res.status(400).json({
        success: false,
        message: 'Active must be true or false.'
      });
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const updated = await client.query(
        `UPDATE reward_rates
         SET points_required = CASE WHEN $2 THEN $3 ELSE points_required END,
             reward_value = CASE WHEN $4 THEN $5 ELSE reward_value END,
             active = CASE WHEN $6 THEN $7 ELSE active END,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, reward_type, points_required, reward_value,
                   active, updated_at`,
        [
          req.params.id,
          hasPoints,
          hasPoints ? Number(body.points_required) : null,
          hasValue,
          hasValue ? Number(body.reward_value) : null,
          hasActive,
          hasActive ? body.active : null
        ]
      );

      if (!updated.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({
          success: false,
          message: 'Reward rate not found.'
        });
      }

      const rate = updated.rows[0];

      await client.query(
        `INSERT INTO admin_audit_log
           (admin_id, action, target_type, target_id, details, ip_address)
         VALUES ($1, 'reward_rate.updated', 'reward_rate', $2, $3::jsonb, $4)`,
        [
          String(getUserId(req)),
          rate.id,
          JSON.stringify({
            points_required: rate.points_required,
            reward_value: rate.reward_value,
            active: rate.active
          }),
          req.ip || null
        ]
      );

      await client.query('COMMIT');

      res.json({
        success: true,
        message: 'Reward rate updated.',
        rate
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Update reward rate:', error);

      res.status(500).json({
        success: false,
        message: 'Could not update reward rate.'
      });
    } finally {
      client.release();
    }
  });

  // ============================================================
  // REDEMPTION QUEUE
  // ============================================================

  router.get('/redemptions', async (req, res) => {
    try {
      const allowedStatuses = [
        'pending', 'processing', 'completed', 'failed', 'reversed'
      ];

      const status = req.query.status;

      if (status && !allowedStatuses.includes(status)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid redemption status.'
        });
      }

      const values = [];
      let where = '';

      if (status) {
        values.push(status);
        where = 'WHERE rr.status = $1';
      }

      const result = await pool.query(
        `SELECT rr.id, rr.user_id, rr.reward_type,
                rr.points_spent, rr.reward_value,
                rr.recipient_details, rr.status,
                rr.provider_reference, rr.created_at, rr.updated_at,
                COALESCE(mp.full_name, 'Member') AS member_name
         FROM reward_redemptions rr
         LEFT JOIN public.member_profiles mp
           ON mp.user_id = rr.user_id
         ${where}
         ORDER BY rr.created_at DESC
         LIMIT 200`,
        values
      );

      res.json({
        success: true,
        redemptions: result.rows
      });
    } catch (error) {
      console.error('Admin redemption queue:', error);

      res.status(500).json({
        success: false,
        message: 'Could not load redemption requests.'
      });
    }
  });

  // Status transitions:
  // pending -> processing
  // pending -> failed
  // processing -> completed
  // processing -> failed
  //
  // Failed requests receive one wallet reversal.

  router.patch('/redemptions/:id/status', async (req, res) => {
    const body = req.body || {};
    const newStatus = body.status;

    if (!['processing', 'completed', 'failed'].includes(newStatus)) {
      return res.status(400).json({
        success: false,
        message: 'Status must be processing, completed or failed.'
      });
    }

    const providerReference =
      typeof body.provider_reference === 'string'
        ? body.provider_reference.trim().slice(0, 200)
        : null;

    const adminNotes =
      typeof body.notes === 'string'
        ? body.notes.trim().slice(0, 2000)
        : '';

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const locked = await client.query(
        `SELECT id, user_id, reward_type, points_spent,
                reward_value, status
         FROM reward_redemptions
         WHERE id = $1
         FOR UPDATE`,
        [req.params.id]
      );

      if (!locked.rowCount) {
        await client.query('ROLLBACK');

        return res.status(404).json({
          success: false,
          message: 'Redemption request not found.'
        });
      }

      const redemption = locked.rows[0];

      const validTransition =
        (redemption.status === 'pending' &&
          ['processing', 'failed'].includes(newStatus)) ||
        (redemption.status === 'processing' &&
          ['completed', 'failed'].includes(newStatus));

      if (!validTransition) {
        await client.query('ROLLBACK');

        return res.status(409).json({
          success: false,
          message: `Cannot change redemption from ${redemption.status} to ${newStatus}.`
        });
      }

      if (newStatus === 'completed' && !providerReference) {
        await client.query('ROLLBACK');

        return res.status(400).json({
          success: false,
          message: 'A provider reference is required to mark a reward completed.'
        });
      }

      const updated = await client.query(
        `UPDATE reward_redemptions
         SET status = $2,
             provider_reference = CASE
               WHEN $3::text IS NOT NULL THEN $3
               ELSE provider_reference
             END,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, user_id, reward_type, points_spent,
                   reward_value, status, provider_reference, updated_at`,
        [redemption.id, newStatus, providerReference]
      );

      // Rejection/failure refunds the original points.
      // The unique reference prevents duplicate refund entries.
      if (newStatus === 'failed') {
        await client.query(
          `INSERT INTO wallet_transactions
             (user_id, points, transaction_type, reason,
              reference_id, description)
           VALUES ($1, $2, 'reversal', 'redemption_refund', $3, $4)
           ON CONFLICT (reference_id) DO NOTHING`,
          [
            redemption.user_id,
            redemption.points_spent,
            `reversal:${redemption.id}`,
            `Refund for failed reward redemption ${redemption.id}`
          ]
        );
      }

      const title =
        newStatus === 'processing'
          ? 'Reward request approved'
          : newStatus === 'completed'
            ? 'Reward completed'
            : 'Reward request rejected';

      const message =
        newStatus === 'processing'
          ? 'Your reward request has been approved and is being processed.'
          : newStatus === 'completed'
            ? 'Your reward request has been marked as completed.'
            : `Your reward request was rejected. ${redemption.points_spent} points have been returned to your wallet.${adminNotes ? ' Note: ' + adminNotes : ''}`;

      await client.query(
        `INSERT INTO notifications
           (user_id, title, message, notification_type, reference_id)
         VALUES ($1, $2, $3, 'reward_redemption', $4)`,
        [
          redemption.user_id,
          title,
          message,
          redemption.id
        ]
      );

      await client.query(
        `INSERT INTO admin_audit_log
           (admin_id, action, target_type, target_id, details, ip_address)
         VALUES ($1, $2, 'reward_redemption', $3, $4::jsonb, $5)`,
        [
          String(getUserId(req)),
          `redemption.${newStatus}`,
          redemption.id,
          JSON.stringify({
            previous_status: redemption.status,
            new_status: newStatus,
            points_refunded: newStatus === 'failed'
              ? Number(redemption.points_spent)
              : 0,
            provider_reference: providerReference,
            notes: adminNotes
          }),
          req.ip || null
        ]
      );

      await client.query('COMMIT');

      res.json({
        success: true,
        message: newStatus === 'failed'
          ? 'Redemption rejected and points refunded.'
          : `Redemption marked ${newStatus}.`,
        redemption: updated.rows[0]
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Admin redemption status update:', error);

      res.status(500).json({
        success: false,
        message: 'Could not update redemption request.'
      });
    } finally {
      client.release();
    }
  });


  // Combined GPS map data: legacy reports, incidents and polling-unit observations.
  router.get('/geographic/reports', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT * FROM (
          SELECT
            id::text AS id,
            report_reference AS reference,
            report_reference,
            state,
            lga AS local_government,
            lga,
            ward,
            polling_unit,
            election_type,
            incident_category AS category,
            incident_category,
            CASE status
              WHEN 'submitted' THEN 'pending'
              WHEN 'under_review' THEN 'reviewing'
              ELSE status
            END AS status,
            latitude,
            longitude,
            created_at,
            'legacy_report'::text AS record_type
          FROM election_reports
          WHERE latitude IS NOT NULL AND longitude IS NOT NULL

          UNION ALL

          SELECT
            id::text,
            incident_reference AS reference,
            incident_reference AS report_reference,
            state_code AS state,
            lga_code AS local_government,
            lga_code AS lga,
            ward_code AS ward,
            polling_unit_code AS polling_unit,
            NULL::text AS election_type,
            incident_type AS category,
            incident_type AS incident_category,
            CASE status
              WHEN 'submitted' THEN 'pending'
              WHEN 'under_review' THEN 'reviewing'
              ELSE status
            END AS status,
            latitude,
            longitude,
            created_at,
            'incident'::text AS record_type
          FROM election_incidents
          WHERE latitude IS NOT NULL AND longitude IS NOT NULL

          UNION ALL

          SELECT
            id::text,
            observation_reference AS reference,
            observation_reference AS report_reference,
            state_code AS state,
            lga_code AS local_government,
            lga_code AS lga,
            ward_code AS ward,
            polling_unit_code AS polling_unit,
            NULL::text AS election_type,
            observation_type AS category,
            observation_type AS incident_category,
            CASE status
              WHEN 'submitted' THEN 'pending'
              WHEN 'under_review' THEN 'reviewing'
              ELSE status
            END AS status,
            latitude,
            longitude,
            created_at,
            'observation'::text AS record_type
          FROM polling_unit_observations
          WHERE latitude IS NOT NULL AND longitude IS NOT NULL
        ) gps_reports
        ORDER BY created_at DESC
        LIMIT 3000`
      );

      res.json({
        success: true,
        count: result.rows.length,
        reports: result.rows
      });
    } catch (error) {
      console.error('Admin geographic reports:', error.message);
      res.status(500).json({
        success: false,
        error: 'Could not load geographic election reports'
      });
    }
  });

  return router;
}

module.exports = createAdminRouter;
