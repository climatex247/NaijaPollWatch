-- Migration 028: auditable incident referral and acknowledgement register.
-- This records human-initiated referrals; it does not send messages to external agencies.

CREATE TABLE IF NOT EXISTS election_incident_referrals (
    id BIGSERIAL PRIMARY KEY,
    incident_id BIGINT NOT NULL REFERENCES election_incidents(id) ON DELETE RESTRICT,
    incident_reference VARCHAR(40) NOT NULL,
    receiving_organisation VARCHAR(180) NOT NULL,
    receiving_contact_name VARCHAR(160),
    receiving_contact_details VARCHAR(240),
    contact_method VARCHAR(20) NOT NULL CHECK (
        contact_method IN ('phone', 'sms', 'email', 'in_person', 'other')
    ),
    referral_reason TEXT NOT NULL,
    referral_status VARCHAR(24) NOT NULL DEFAULT 'initiated' CHECK (
        referral_status IN ('initiated', 'contacted', 'acknowledged', 'action_reported', 'closed', 'unsuccessful')
    ),
    external_reference VARCHAR(120),
    outcome_notes TEXT,
    referred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    acknowledged_at TIMESTAMPTZ,
    closed_at TIMESTAMPTZ,
    created_by TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_incident_referrals_incident
    ON election_incident_referrals(incident_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_incident_referrals_status
    ON election_incident_referrals(referral_status, referred_at DESC);
CREATE INDEX IF NOT EXISTS idx_incident_referrals_created
    ON election_incident_referrals(created_at DESC);
