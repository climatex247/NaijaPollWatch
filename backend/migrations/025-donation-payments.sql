CREATE TABLE IF NOT EXISTS public.donation_payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reference VARCHAR(80) NOT NULL UNIQUE,
    donor_name VARCHAR(160),
    donor_email VARCHAR(254) NOT NULL,
    amount_kobo BIGINT NOT NULL CHECK (amount_kobo >= 10000),
    currency CHAR(3) NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','success','failed','abandoned')),
    gateway VARCHAR(30) NOT NULL DEFAULT 'paystack',
    paystack_transaction_id VARCHAR(80),
    channel VARCHAR(80),
    paid_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS donation_payments_status_created_idx
    ON public.donation_payments(status, created_at DESC);
CREATE INDEX IF NOT EXISTS donation_payments_email_idx
    ON public.donation_payments(donor_email, created_at DESC);
