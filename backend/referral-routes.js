'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const createReferralWallet = require('./referral-wallet');

function registerReferralRoutes(app, { pool, authenticate, getUserId }) {
    if (!app || !pool || !authenticate || !getUserId) {
        throw new Error('Referral routes require app, pool, authentication and user ID');
    }

    const router = express.Router();
    const wallet = createReferralWallet(pool);

    // Public endpoint: throttle invitation-code probing and enumeration.
    const referralValidationLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 20,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        message: { success: false, valid: false, message: 'Too many validation attempts. Please wait and try again.' }
    });
    app.post('/api/referrals/validate', referralValidationLimiter, async (req, res) => {
        try {
            const code = typeof req.body?.referralCode === 'string'
                ? req.body.referralCode.trim().toUpperCase().slice(0, 32)
                : '';

            if (!code) {
                return res.status(400).json({
                    success: false,
                    valid: false,
                    message: 'Enter an invitation code.'
                });
            }

            const result = await wallet.validateReferralCode(code);

            return res.status(result.valid ? 200 : 400).json({
                success: result.valid,
                valid: result.valid,
                message: result.valid
                    ? 'Invitation code is valid.'
                    : 'Invalid invitation code.'
            });
        } catch (error) {
            console.error('Referral validation failed:', error.message);
            return res.status(500).json({
                success: false,
                valid: false,
                message: 'Unable to validate invitation code right now.'
            });
        }
    });

    router.use(authenticate);

    function currentUser(req) {
        const id = getUserId(req);
        if (!id) throw new Error('Authenticated member ID is unavailable');
        return String(id);
    }

    router.get('/summary', async (req, res) => {
        try {
            const userId = currentUser(req);

            const [code, balance, stats] = await Promise.all([
                wallet.ensureReferralCode(userId),
                wallet.getWallet(userId),
                pool.query(
                    `SELECT
                        COUNT(*)::int AS total_referrals,
                        COUNT(*) FILTER (WHERE status = 'qualified')::int
                            AS qualified_referrals,
                        COUNT(*) FILTER (WHERE status = 'pending')::int
                            AS pending_referrals,
                        COUNT(*) FILTER (
                            WHERE auth_user."emailVerified" IS TRUE
                        )::int AS verified_members,
                        COUNT(*) FILTER (
                            WHERE auth_user.id IS NULL
                               OR auth_user."emailVerified" IS NOT TRUE
                        )::int AS awaiting_verification
                     FROM referrals r
                     LEFT JOIN neon_auth."user" auth_user
                        ON auth_user.id::text = r.referred_user_id
                     WHERE r.referrer_id = $1`,
                    [userId]
                )
            ]);

            res.json({
                success: true,
                referral_code: code,
                wallet: balance,
                stats: stats.rows[0]
            });
        } catch (error) {
            console.error('Referral summary failed:', error.message);
            res.status(500).json({
                success: false,
                message: 'Could not load your referral summary.'
            });
        }
    });

    router.get('/transactions', async (req, res) => {
        try {
            const rows = await wallet.getTransactions(currentUser(req));

            res.json({
                success: true,
                transactions: rows.map(row => ({
                    ...row,
                    amount: Number(row.points),
                    type: row.transaction_type,
                    reference: row.reason
                }))
            });
        } catch (error) {
            console.error('Referral transactions failed:', error.message);
            res.status(500).json({
                success: false,
                message: 'Could not load wallet transactions.'
            });
        }
    });

    router.get('/history', async (req, res) => {
        try {
            const result = await pool.query(
                `SELECT
                    r.id,
                    r.referred_user_id,
                    COALESCE(mp.full_name, 'Referred member') AS member_name,
                    r.status,
                    r.created_at,
                    r.qualified_at,
                    COALESCE(wt.points, 0) AS reward_amount
                 FROM referrals r
                 LEFT JOIN public.member_profiles mp
                    ON mp.user_id = r.referred_user_id
                 LEFT JOIN wallet_transactions wt
                    ON wt.reference_id = 'referral:' || r.id::text
                 WHERE r.referrer_id = $1
                 ORDER BY r.created_at DESC
                 LIMIT 200`,
                [currentUser(req)]
            );

            res.json({
                success: true,
                referrals: result.rows.map(row => ({
                    ...row,
                    reward_amount: Number(row.reward_amount)
                }))
            });
        } catch (error) {
            console.error('Referral history failed:', error.message);
            res.status(500).json({
                success: false,
                message: 'Could not load referral history.'
            });
        }
    });

    router.post('/redeem', async (req, res) => {
        const userId = currentUser(req);
        const body = req.body || {};

        const methodMap = {
            airtime: 'airtime',
            data: 'data',
            bank: 'bank',
            bank_withdrawal: 'bank'
        };

        const rewardType = methodMap[body.method];
        const points = Number(body.amount);
        const destination = typeof body.destination === 'string'
            ? body.destination.trim()
            : '';

        if (
            !rewardType ||
            !Number.isSafeInteger(points) ||
            points <= 0 ||
            !destination ||
            destination.length > 200
        ) {
            return res.status(400).json({
                success: false,
                message: 'Enter a valid redemption method, points amount and destination.'
            });
        }

        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            // Serialize redemption requests for this member to prevent
            // concurrent requests from spending the same wallet balance.
            await client.query(
                'SELECT pg_advisory_xact_lock(hashtext($1))',
                [userId]
            );

            const rate = await client.query(
                `SELECT points_required, reward_value
                 FROM reward_rates
                 WHERE reward_type = $1
                   AND active = TRUE
                   AND points_required = $2
                 ORDER BY updated_at DESC
                 LIMIT 1`,
                [rewardType, points]
            );

            if (!rate.rowCount) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    message: 'This redemption option is not configured yet. Please contact the administrator.'
                });
            }

            const balanceResult = await client.query(
                `SELECT COALESCE(SUM(
                    CASE
                        WHEN transaction_type IN ('credit', 'reversal')
                            THEN points
                        WHEN transaction_type = 'debit'
                            THEN -points
                        ELSE 0
                    END
                 ), 0) AS balance
                 FROM wallet_transactions
                 WHERE user_id = $1`,
                [userId]
            );

            const balance = Number(balanceResult.rows[0].balance);

            if (balance < points) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    message: 'Your available wallet balance is insufficient.'
                });
            }

            const redemption = await client.query(
                `INSERT INTO reward_redemptions
                    (user_id, reward_type, points_spent, reward_value,
                     recipient_details, status)
                 VALUES ($1, $2, $3, $4, $5::jsonb, 'pending')
                 RETURNING id, reward_type, points_spent, reward_value,
                           status, created_at`,
                [
                    userId,
                    rewardType,
                    points,
                    rate.rows[0].reward_value,
                    JSON.stringify({ destination })
                ]
            );

            const item = redemption.rows[0];

            await client.query(
                `INSERT INTO wallet_transactions
                    (user_id, points, transaction_type, reason,
                     reference_id, description)
                 VALUES ($1, $2, 'debit', 'redemption', $3, $4)`,
                [
                    userId,
                    points,
                    `redemption:${item.id}`,
                    `Reward redemption request (${rewardType})`
                ]
            );

            await client.query('COMMIT');

            res.status(201).json({
                success: true,
                message: 'Your redemption request has been submitted for review.',
                redemption: item
            });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            console.error('Reward redemption failed:', error.message);

            res.status(500).json({
                success: false,
                message: 'Your redemption request could not be submitted.'
            });
        } finally {
            client.release();
        }
    });

    app.use('/api/referrals', router);
    console.log('REFERRAL AND WALLET ROUTES: READY');
}

module.exports = registerReferralRoutes;
