const { randomBytes } = require('node:crypto');
const geo = require('nigeria-inec-geo');

const ALLOWED_CATEGORIES = [
    'Member',
    'Journalist',
    'Volunteer',
    'Politician',
    'Ward Leader',
    'Women Leader',
    'Youth Leader',
    'Election Observer',
    'Other'
];

function generateMembershipId() {
    const year = new Date().getFullYear();
    return `NPW-${year}-${randomBytes(6).toString('hex').toUpperCase()}`;
}

async function registerMemberProfileRoutes(app, getPool) {
async function createMemberAuthenticator({ jwksUrl, jwks, pool }) {
    if (!jwks && !jwksUrl) {
        throw new Error('NEON_AUTH_JWKS_URL is missing');
    }

    const { createRemoteJWKSet, jwtVerify } = await import('jose');
    const JWKS = jwks || createRemoteJWKSet(new URL(jwksUrl));

    return async function authenticateMember(req, res, next) {
        try {
            const authorization = req.headers.authorization || '';
            const match = authorization.match(/^Bearer\\s+(.+)$/i);

            if (!match) {
                return res.status(401).json({
                    success: false,
                    message: 'Authentication required.'
                });
            }

            const { payload } = await jwtVerify(match[1], JWKS);

            if (!payload.sub) {
                return res.status(401).json({
                    success: false,
                    message: 'Invalid authentication token.'
                });
            }

            req.memberUserId = String(payload.sub);
            const accountControl = await pool.query(
                'SELECT status, reason FROM public.member_account_controls WHERE user_id = $1',
                [req.memberUserId]
            );
            if (accountControl.rowCount && accountControl.rows[0].status === 'suspended') {
                return res.status(403).json({
                    success: false,
                    code: 'ACCOUNT_SUSPENDED',
                    message: 'This Naija Poll Watch account is suspended. Contact the platform administrator for assistance.'
                });
            }
            req.memberEmail = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
            req.memberEmailVerified = payload.email_verified === true;
            next();
        } catch (error) {
            console.error('Member authentication failed:', error.message);

            return res.status(401).json({
                success: false,
                message: 'Your session is invalid or expired. Please sign in again.'
            });
        }
    };
}

async function registerMemberProfileRoutes(app, getPool) {
    const pool = getPool();
    const authenticateMember = await createMemberAuthenticator({
        jwksUrl: process.env.NEON_AUTH_JWKS_URL,
        pool
    });

    const pool = getPool();

    await pool.query(`
        CREATE TABLE IF NOT EXISTS public.member_profiles (
            user_id TEXT PRIMARY KEY,
            membership_id TEXT NOT NULL UNIQUE,
            full_name VARCHAR(160) NOT NULL,
            phone VARCHAR(30) NOT NULL,
            membership_category VARCHAR(40) NOT NULL,
            state VARCHAR(100) NOT NULL,
            lga VARCHAR(120) NOT NULL,
            ward VARCHAR(120) NOT NULL,
            polling_unit VARCHAR(180) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

            CONSTRAINT member_category_check
            CHECK (membership_category IN (
                'Member',
                'Journalist',
                'Volunteer',
                'Politician',
                'Ward Leader',
                'Women Leader',
                'Youth Leader',
                'Election Observer',
                'Other'
            ))
        )
    `);

    await pool.query(`
        ALTER TABLE public.member_profiles
        ADD COLUMN IF NOT EXISTS state_code VARCHAR(2),
        ADD COLUMN IF NOT EXISTS lga_code VARCHAR(2),
        ADD COLUMN IF NOT EXISTS ward_code VARCHAR(2),
        ADD COLUMN IF NOT EXISTS polling_unit_code VARCHAR(10)
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS public.member_account_controls (
            user_id TEXT PRIMARY KEY,
            status VARCHAR(20) NOT NULL DEFAULT 'active'
                CHECK (status IN ('active','suspended')),
            reason VARCHAR(1000),
            updated_by TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS member_account_controls_status_idx
        ON public.member_account_controls(status, updated_at DESC)
    `);

    console.log('MEMBER PROFILES TABLE: READY');

    app.post(
        '/api/members/profile',
        authenticateMember,
        async (req, res) => {
            try {
                const {
                    fullName,
                    phone,
                    category,
                    stateCode,
                    lgaCode,
                    wardCode,
                    pollingUnitCode,
                    referralCode
                } = req.body || {};

                const clean = value =>
                    typeof value === 'string' ? value.trim() : '';

                const name = clean(fullName);
                const cleanPhone = clean(phone);
                const cleanCategory = clean(category);
                const sc = clean(stateCode);
                const lc = clean(lgaCode);
                const wc = clean(wardCode);
                const puc = clean(pollingUnitCode);

                if (
                    !name || !cleanPhone || !cleanCategory ||
                    !sc || !lc || !wc || !puc
                ) {
                    return res.status(400).json({
                        success: false,
                        message: 'Complete all membership and location fields.'
                    });
                }

                if (name.length > 160 || cleanPhone.length > 30) {
                    return res.status(400).json({
                        success: false,
                        message: 'A profile field exceeds its allowed length.'
                    });
                }

                if (!ALLOWED_CATEGORIES.includes(cleanCategory)) {
                    return res.status(400).json({
                        success: false,
                        message: 'Invalid membership category.'
                    });
                }

                // Validate the complete location hierarchy against INEC data.
                const state = geo.states().find(item => item.code === sc);

                if (!state) {
                    return res.status(400).json({
                        success: false,
                        message: 'Invalid state selection.'
                    });
                }

                const lga = geo.lgas({ state: state.name })
                    .find(item => item.code === lc);

                if (!lga) {
                    return res.status(400).json({
                        success: false,
                        message: 'Invalid LGA for the selected state.'
                    });
                }

                const ward = geo.wards({
                    state: state.name,
                    lga: lga.name
                }).find(item => item.code === wc);

                if (!ward) {
                    return res.status(400).json({
                        success: false,
                        message: 'Invalid ward for the selected LGA.'
                    });
                }

                const pollingUnit = geo.pollingUnits({
                    state: state.name,
                    lga: lga.name,
                    ward: ward.name
                }).find(item => item.code === puc);

                if (!pollingUnit) {
                    return res.status(400).json({
                        success: false,
                        message: 'Invalid polling unit for the selected ward.'
                    });
                }

                const cleanReferralCode =
                    typeof referralCode === 'string'
                        ? referralCode.trim().toUpperCase().slice(0, 32)
                        : '';

                const db = getPool();
                const authAccount = await db.query(
                    `SELECT email, "emailVerified"
                     FROM neon_auth."user"
                     WHERE id::text = $1
                     LIMIT 1`,
                    [req.memberUserId]
                );

                if (!authAccount.rowCount || authAccount.rows[0].emailVerified !== true) {
                    return res.status(403).json({
                        success: false,
                        message: 'Please verify your email address before saving your membership profile.'
                    });
                }

                // Use Neon Auth's database record as the source of truth,
                // rather than relying on optional JWT email-verification claims.
                req.memberEmail = String(authAccount.rows[0].email || '').trim().toLowerCase();
                req.memberEmailVerified = true;

                const existingAdmin = await db.query(
                    'SELECT role FROM admin_roles WHERE user_id = $1 LIMIT 1',
                    [req.memberUserId]
                );

                let isAdministrator = existingAdmin.rowCount > 0;

                // First-time admin access is granted only to verified emails explicitly
                // configured by the owner in Render environment variables.
                if (!isAdministrator && req.memberEmail && req.memberEmailVerified) {
                    const superAdmins = (process.env.SUPER_ADMIN_EMAILS || '')
                        .split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
                    const admins = (process.env.ADMIN_REGISTRATION_EMAILS || '')
                        .split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
                    const role = superAdmins.includes(req.memberEmail)
                        ? 'super_admin'
                        : admins.includes(req.memberEmail) ? 'admin' : null;

                    if (role) {
                        await db.query(
                            `INSERT INTO admin_roles (user_id, role)
                             SELECT $1, $2
                             WHERE NOT EXISTS (
                                 SELECT 1 FROM admin_roles WHERE user_id = $1
                             )`,
                            [req.memberUserId, role]
                        );
                        isAdministrator = true;
                    }
                }

                const existing = await db.query(
                    `SELECT membership_id
                     FROM public.member_profiles
                     WHERE user_id = $1`,
                    [req.memberUserId]
                );

                const createReferralWallet = require('./referral-wallet');
                const referralWallet = createReferralWallet(db);

                // A non-admin account needs an invitation before its first profile
                // is saved. Also allow a safe retry if profile creation succeeded but
                // referral attribution previously failed: an existing profile with no
                // referral row can still complete its original pending attribution.
                const priorReferral = !isAdministrator
                    ? await db.query(
                        'SELECT referrer_id, referral_code FROM referrals WHERE referred_user_id = $1 LIMIT 1',
                        [req.memberUserId]
                    )
                    : { rowCount: 0, rows: [] };

                const needsReferralAttribution =
                    !isAdministrator && !priorReferral.rowCount;

                if (needsReferralAttribution) {
                    if (!cleanReferralCode) {
                        return res.status(400).json({
                            success: false,
                            message: 'A valid invitation referral code is required for member registration.'
                        });
                    }

                    const referralCheck = await referralWallet.validateReferralCode(cleanReferralCode);
                    if (!referralCheck.valid) {
                        return res.status(400).json({
                            success: false,
                            message: 'This invitation code is invalid. Please use a valid referral code.'
                        });
                    }
                }

                const membershipId =
                    existing.rows[0]?.membership_id ||
                    generateMembershipId();

                const result = await db.query(
                    `INSERT INTO public.member_profiles (
                        user_id,
                        membership_id,
                        full_name,
                        phone,
                        membership_category,
                        state,
                        lga,
                        ward,
                        polling_unit,
                        state_code,
                        lga_code,
                        ward_code,
                        polling_unit_code
                    )
                    VALUES (
                        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13
                    )
                    ON CONFLICT (user_id)
                    DO UPDATE SET
                        full_name = EXCLUDED.full_name,
                        phone = EXCLUDED.phone,
                        membership_category = EXCLUDED.membership_category,
                        state = EXCLUDED.state,
                        lga = EXCLUDED.lga,
                        ward = EXCLUDED.ward,
                        polling_unit = EXCLUDED.polling_unit,
                        state_code = EXCLUDED.state_code,
                        lga_code = EXCLUDED.lga_code,
                        ward_code = EXCLUDED.ward_code,
                        polling_unit_code = EXCLUDED.polling_unit_code,
                        updated_at = NOW()
                    RETURNING
                        membership_id,
                        full_name,
                        phone,
                        membership_category,
                        state,
                        lga,
                        ward,
                        polling_unit,
                        state_code,
                        lga_code,
                        ward_code,
                        polling_unit_code,
                        created_at,
                        updated_at`,
                    [
                        req.memberUserId,
                        membershipId,
                        name,
                        cleanPhone,
                        cleanCategory,
                        state.name,
                        lga.name,
                        ward.name,
                        pollingUnit.name,
                        sc,
                        lc,
                        wc,
                        puc
                    ]
                );
                // Complete attribution after profile save. If this step fails, a
                // retry can safely finish it because we check the referrals table
                // independently of whether the profile already exists.
                if (needsReferralAttribution) {
                    await referralWallet.registerReferral(
                        req.memberUserId,
                        cleanReferralCode
                    );
                }

                return res.json({
                    success: true,
                    message: 'Membership profile saved successfully.',
                    profile: result.rows[0]
                });

            } catch (error) {
                console.error('Profile save failed:', error.message);

                return res.status(500).json({
                    success: false,
                    message: 'Unable to save membership profile.'
                });
            }
        }
    );

    app.get(
        '/api/members/profile',
        authenticateMember,
        async (req, res) => {
            try {
                const result = await getPool().query(
                    `SELECT
                        p.membership_id,
                        p.full_name,
                        p.phone,
                        p.membership_category,
                        p.state,
                        p.lga,
                        p.ward,
                        p.polling_unit,
                        p.state_code,
                        p.lga_code,
                        p.ward_code,
                        p.polling_unit_code,
                        p.created_at,
                        p.updated_at,
                        u.email
                     FROM public.member_profiles p
                     LEFT JOIN neon_auth."user" u ON u.id::text = p.user_id
                     WHERE p.user_id = $1`,
                    [req.memberUserId]
                );

                if (!result.rows.length) {
                    return res.status(404).json({
                        success: false,
                        message: 'Membership profile not found.'
                    });
                }

                return res.json({
                    success: true,
                    profile: result.rows[0]
                });

            } catch (error) {
                console.error('Profile retrieval failed:', error.message);

                return res.status(500).json({
                    success: false,
                    message: 'Unable to retrieve membership profile.'
                });
            }
        }
    );
    return {
        authenticate: authenticateMember,
        getUserId: (req) => req.memberUserId
    };
}

module.exports = { registerMemberProfileRoutes, createMemberAuthenticator };
