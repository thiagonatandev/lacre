CREATE TABLE sessions (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    nonce       text        NOT NULL,
    public_key  jsonb       NOT NULL,
    challenge   jsonb       NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL,
    consumed_at timestamptz
);

-- Used by the cleanup routine.
CREATE INDEX sessions_created_at_idx ON sessions (created_at);
