CREATE TABLE IF NOT EXISTS referral_codes (
    user_id TEXT PRIMARY KEY,
    referral_code VARCHAR(32) UNIQUE NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS referrals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    referrer_id TEXT NOT NULL,
    referred_user_id TEXT NOT NULL UNIQUE,
    referral_code VARCHAR(32) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'qualified', 'rejected')),
    qualified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (referrer_id <> referred_user_id)
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL,
    points NUMERIC(14,2) NOT NULL,
    transaction_type VARCHAR(20) NOT NULL
        CHECK (transaction_type IN ('credit', 'debit', 'reversal')),
    reason VARCHAR(40) NOT NULL,
    reference_id TEXT UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reward_rates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reward_type VARCHAR(20) NOT NULL
        CHECK (reward_type IN ('airtime', 'data', 'bank')),
    points_required NUMERIC(14,2) NOT NULL CHECK (points_required > 0),
    reward_value NUMERIC(14,2) NOT NULL CHECK (reward_value > 0),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reward_redemptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL,
    reward_type VARCHAR(20) NOT NULL
        CHECK (reward_type IN ('airtime', 'data', 'bank')),
    points_spent NUMERIC(14,2) NOT NULL CHECK (points_spent > 0),
    reward_value NUMERIC(14,2) NOT NULL,
    recipient_details JSONB NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'reversed')),
    provider_reference TEXT UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS referrals_referrer_idx
    ON referrals(referrer_id);

CREATE INDEX IF NOT EXISTS wallet_user_history_idx
    ON wallet_transactions(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS redemption_user_history_idx
    ON reward_redemptions(user_id, created_at DESC);
