CREATE TABLE IF NOT EXISTS member_friend_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    requester_id TEXT NOT NULL,
    recipient_id TEXT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','accepted','declined','cancelled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT friend_request_not_self CHECK (requester_id <> recipient_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS member_friend_requests_pending_pair_idx
ON member_friend_requests (LEAST(requester_id, recipient_id), GREATEST(requester_id, recipient_id))
WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS member_friendships (
    user_id TEXT NOT NULL,
    friend_user_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, friend_user_id),
    CONSTRAINT friendship_not_self CHECK (user_id <> friend_user_id)
);

CREATE INDEX IF NOT EXISTS member_friendships_friend_idx
ON member_friendships(friend_user_id);
