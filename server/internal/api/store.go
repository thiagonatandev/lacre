package api

import (
	"context"
	"crypto/ecdsa"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/thiagonatandev/lacre/server/internal/envelope"
)

var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

type storedSession struct {
	envelope.Session
	publicKey *ecdsa.PublicKey
	expired   bool
}

func insertSession(ctx context.Context, pool *pgxpool.Pool, nonce string, publicKey []byte, drawn challenge) (id string, expiresAt time.Time, err error) {
	err = pool.QueryRow(ctx, `
		INSERT INTO sessions (nonce, public_key, challenge, expires_at)
		VALUES ($1, $2, $3, now() + interval '120 seconds')
		RETURNING id::text, expires_at`,
		nonce, publicKey, drawn,
	).Scan(&id, &expiresAt)
	if err != nil {
		return "", time.Time{}, fmt.Errorf("insert session: %w", err)
	}
	return id, expiresAt, nil
}

func findSession(ctx context.Context, pool *pgxpool.Pool, id string) (*storedSession, error) {
	id = strings.ToLower(id)
	if !uuidPattern.MatchString(id) {
		return nil, fail(sessionNotFound, "id is not a UUID")
	}
	s := storedSession{Session: envelope.Session{ID: id}}
	var publicKey []byte
	var drawn challenge
	err := pool.QueryRow(ctx, `
		SELECT nonce, public_key, challenge, expires_at <= now()
		FROM sessions WHERE id = $1`, id,
	).Scan(&s.Nonce, &publicKey, &drawn, &s.expired)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, fail(sessionNotFound, "no such session")
	}
	if err != nil {
		return nil, fmt.Errorf("find session: %w", err)
	}
	if s.publicKey, err = envelope.ParsePublicKey(publicKey); err != nil {
		// %v drops the code: a bad stored key is our fault, not the client's.
		return nil, fmt.Errorf("stored public key: %v", err)
	}
	for _, step := range drawn.Steps {
		s.Challenge = append(s.Challenge, envelope.Requested(step))
	}
	return &s, nil
}

// consumeSession marks the session as used. Concurrent calls for the same
// session succeed exactly once.
func consumeSession(ctx context.Context, pool *pgxpool.Pool, id string) error {
	err := pool.QueryRow(ctx, `
		UPDATE sessions SET consumed_at = now()
		WHERE id = $1 AND consumed_at IS NULL AND expires_at > now()
		RETURNING id::text`, id,
	).Scan(&id)
	if err == nil {
		return nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("consume session: %w", err)
	}

	var used bool
	err = pool.QueryRow(ctx, `SELECT consumed_at IS NOT NULL FROM sessions WHERE id = $1`, id).Scan(&used)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return fail(sessionNotFound, "session was deleted")
	case err != nil:
		return fmt.Errorf("check consumed session: %w", err)
	case used:
		return fail(sessionUsed, "session was already used")
	default:
		return fail(sessionExpired, "session has expired")
	}
}

// DeleteOldSessions removes sessions created more than 24 hours ago.
func DeleteOldSessions(ctx context.Context, pool *pgxpool.Pool) error {
	_, err := pool.Exec(ctx, `DELETE FROM sessions WHERE created_at < now() - interval '24 hours'`)
	if err != nil {
		return fmt.Errorf("delete old sessions: %w", err)
	}
	return nil
}
