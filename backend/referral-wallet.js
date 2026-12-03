const crypto = require('crypto');

function createReferralWallet(pool) {
  if (!pool) throw new Error('PostgreSQL pool is required');

  async function ensureReferralCode(userId) {
    if (!userId) throw new Error('User ID is required');

    const existing = await pool.query(
      'SELECT referral_code FROM referral_codes WHERE user_id = $1',
      [userId]
    );

    if (existing.rows.length) return existing.rows[0].referral_code;

    for (let attempt = 0; attempt < 5; attempt++) {
      const code = crypto.randomBytes(5).toString('hex').toUpperCase();

      try {
        await pool.query(
          `INSERT INTO referral_codes (user_id, referral_code)
           VALUES ($1, $2)
           ON CONFLICT (user_id) DO NOTHING`,
          [userId, code]
        );

        const result = await pool.query(
          'SELECT referral_code FROM referral_codes WHERE user_id = $1',
          [userId]
        );

        if (result.rows.length) return result.rows[0].referral_code;
      } catch (error) {
        if (error.code !== '23505') throw error;
      }
    }

    throw new Error('Could not generate a unique referral code');
  }

  async function validateReferralCode(referralCode) {
    const code = typeof referralCode === 'string'
      ? referralCode.trim().toUpperCase().slice(0, 32)
      : '';
    if (!code) return { valid: false };
    const result = await pool.query(
      'SELECT user_id FROM referral_codes WHERE referral_code = $1',
      [code]
    );
    return { valid: result.rowCount > 0 };
  }

  async function registerReferral(referredUserId, referralCode) {
    if (!referredUserId || !referralCode) {
      throw new Error('User ID and referral code are required');
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const owner = await client.query(
        `SELECT user_id FROM referral_codes
         WHERE referral_code = $1`,
        [referralCode.toUpperCase()]
      );

      if (!owner.rows.length) throw new Error('Invalid referral code');

      const referrerId = owner.rows[0].user_id;

      if (referrerId === referredUserId) {
        throw new Error('You cannot refer yourself');
      }

      const inserted = await client.query(
        `INSERT INTO referrals
         (referrer_id, referred_user_id, referral_code)
         VALUES ($1, $2, $3)
         ON CONFLICT (referred_user_id) DO NOTHING
         RETURNING id`,
        [referrerId, referredUserId, referralCode.toUpperCase()]
      );

      if (!inserted.rowCount) {
        const previous = await client.query(
          `SELECT referrer_id, referral_code
           FROM referrals WHERE referred_user_id = $1`,
          [referredUserId]
        );
        if (
          !previous.rows.length ||
          previous.rows[0].referrer_id !== referrerId ||
          previous.rows[0].referral_code !== referralCode.toUpperCase()
        ) {
          throw new Error('This account already has a different referral attribution');
        }
      }

      await client.query('COMMIT');

      return { success: true, status: 'pending' };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function qualifyReferral(referredUserId, pointsAward) {
    const points = Number(pointsAward);

    if (!Number.isFinite(points) || points <= 0) {
      throw new Error('A valid positive points award is required');
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const referral = await client.query(
        `UPDATE referrals
         SET status = 'qualified', qualified_at = NOW()
         WHERE referred_user_id = $1 AND status = 'pending'
         RETURNING id, referrer_id`,
        [referredUserId]
      );

      if (!referral.rows.length) {
        await client.query('ROLLBACK');
        return { success: false, message: 'No pending referral found' };
      }

      const item = referral.rows[0];

      await client.query(
        `INSERT INTO wallet_transactions
         (user_id, points, transaction_type, reason, reference_id, description)
         VALUES ($1, $2, 'credit', 'referral', $3, $4)`,
        [
          item.referrer_id,
          points,
          `referral:${item.id}`,
          'Qualified member referral'
        ]
      );

      await client.query('COMMIT');

      return { success: true, pointsAwarded: points };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function getWallet(userId) {
    const result = await pool.query(
      `SELECT
         COALESCE(SUM(
           CASE
             WHEN transaction_type IN ('credit', 'reversal') THEN points
             WHEN transaction_type = 'debit' THEN -points
             ELSE 0
           END
         ), 0) AS balance,
         COUNT(*) AS transaction_count
       FROM wallet_transactions
       WHERE user_id = $1`,
      [userId]
    );

    return result.rows[0];
  }

  async function getReferralHistory(userId) {
    const result = await pool.query(
      `SELECT id, referred_user_id, status, created_at, qualified_at
       FROM referrals
       WHERE referrer_id = $1
       ORDER BY created_at DESC`,
      [userId]
    );

    return result.rows;
  }

  async function getTransactions(userId) {
    const result = await pool.query(
      `SELECT id, points, transaction_type, reason,
              description, created_at
       FROM wallet_transactions
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 100`,
      [userId]
    );

    return result.rows;
  }

  return {
    validateReferralCode,
    ensureReferralCode,
    registerReferral,
    qualifyReferral,
    getWallet,
    getReferralHistory,
    getTransactions
  };
}

module.exports = createReferralWallet;
