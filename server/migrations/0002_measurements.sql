-- Deliberately unrelated to sessions: nothing here links a measurement to one.
CREATE TABLE measurements (
    id            uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
    code_hash     bytea   NOT NULL UNIQUE CHECK (octet_length(code_hash) = 32),
    created_on    date    NOT NULL DEFAULT ((now() AT TIME ZONE 'UTC')::date),
    camera_kind   text    NOT NULL CHECK (camera_kind IN ('physical', 'virtual', 'unknown')),
    response      jsonb   NOT NULL,
    environment   jsonb   NOT NULL,
    browser       text    NOT NULL,
    browser_major integer,
    os            text    NOT NULL
);

-- Used by the cleanup routine.
CREATE INDEX measurements_created_on_idx ON measurements (created_on);
