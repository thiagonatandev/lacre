package api

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"encoding/base64"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/thiagonatandev/lacre/server/internal/envelope"
)

func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping database test")
	}
	pool, err := pgxpool.New(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	// Checked before anything else, since these tests change and delete rows.
	var database string
	if err := pool.QueryRow(t.Context(), `SELECT current_database()`).Scan(&database); err != nil {
		t.Fatalf("query test database: %v", err)
	}
	if !strings.HasSuffix(database, "_test") {
		t.Fatalf("refusing to run on database %q: its name must end in _test", database)
	}
	var exists bool
	if err := pool.QueryRow(t.Context(), `SELECT to_regclass('sessions') IS NOT NULL`).Scan(&exists); err != nil {
		t.Fatalf("query test database: %v", err)
	}
	if !exists {
		t.Fatal("table sessions does not exist; apply server/migrations/0001_sessions.sql to the test database")
	}
	return pool
}

// measurementsPool also requires the table of the second migration.
func measurementsPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	pool := testPool(t)
	var exists bool
	if err := pool.QueryRow(t.Context(), `SELECT to_regclass('measurements') IS NOT NULL`).Scan(&exists); err != nil {
		t.Fatalf("query test database: %v", err)
	}
	if !exists {
		t.Fatal("table measurements does not exist; apply server/migrations/0002_measurements.sql to the test database")
	}
	return pool
}

func newSession(t *testing.T, h http.Handler, key *ecdsa.PrivateKey) createdSession {
	t.Helper()
	w := serve(h, httptest.NewRequest(http.MethodPost, "/v1/sessions", bytes.NewReader(createBody(t, key))))
	if w.Code != http.StatusCreated {
		t.Fatalf("create session: got %d %s", w.Code, w.Body)
	}
	var s createdSession
	if err := json.Unmarshal(w.Body.Bytes(), &s); err != nil {
		t.Fatal(err)
	}
	return s
}

func send(t *testing.T, h http.Handler, s createdSession, signed string) *httptest.ResponseRecorder {
	t.Helper()
	return serve(h, captureRequest(t, s.SessionID, captureParts(signed, testImage)))
}

func TestDBValidFlow(t *testing.T) {
	pool := testPool(t)
	h := NewHandler(pool, discardLog(), nil)
	key := newKey(t)
	s := newSession(t, h, key)

	if nonce, err := base64.RawURLEncoding.DecodeString(s.Nonce); err != nil || len(nonce) != 32 {
		t.Errorf("nonce %q", s.Nonce)
	}
	if len(s.Challenge.Steps) != 4 {
		t.Errorf("challenge %v", s.Challenge)
	}
	if _, err := time.Parse(expiresAtLayout, s.ExpiresAt); err != nil {
		t.Errorf("expiresAt: %v", err)
	}
	var lifetime float64
	var consumed bool
	row := pool.QueryRow(t.Context(), `
		SELECT extract(epoch FROM expires_at - created_at)::float8, consumed_at IS NOT NULL
		FROM sessions WHERE id = $1`, s.SessionID)
	if err := row.Scan(&lifetime, &consumed); err != nil {
		t.Fatal(err)
	}
	if lifetime != 120 || consumed {
		t.Errorf("lifetime %v s, consumed %v", lifetime, consumed)
	}

	wantCapture(t, send(t, h, s, signEnvelope(t, key, s, nil)), http.StatusOK, "")
}

func TestDBUnknownSession(t *testing.T) {
	h := NewHandler(testPool(t), discardLog(), nil)
	w := serve(h, captureRequest(t, someID, captureParts("a.b.c", testImage)))
	wantCapture(t, w, http.StatusNotFound, sessionNotFound)
}

func TestDBA1Resend(t *testing.T) {
	h := NewHandler(testPool(t), discardLog(), nil)
	key := newKey(t)
	s := newSession(t, h, key)
	signed := signEnvelope(t, key, s, nil)
	wantCapture(t, send(t, h, s, signed), http.StatusOK, "")
	wantCapture(t, send(t, h, s, signed), http.StatusConflict, sessionUsed)
}

func TestDBA2OtherSession(t *testing.T) {
	h := NewHandler(testPool(t), discardLog(), nil)
	key := newKey(t)

	t.Run("other key", func(t *testing.T) {
		otherKey := newKey(t)
		target, other := newSession(t, h, key), newSession(t, h, otherKey)
		w := send(t, h, target, signEnvelope(t, otherKey, other, nil))
		wantCapture(t, w, http.StatusUnprocessableEntity, envelope.SignatureInvalid)
	})
	t.Run("same key", func(t *testing.T) {
		target, other := newSession(t, h, key), newSession(t, h, key)
		w := send(t, h, target, signEnvelope(t, key, other, nil))
		wantCapture(t, w, http.StatusUnprocessableEntity, envelope.EnvelopeInvalid)
	})
}

func TestDBA5WrongKeyDoesNotConsume(t *testing.T) {
	h := NewHandler(testPool(t), discardLog(), nil)
	owner := newKey(t)
	s := newSession(t, h, owner)
	wantCapture(t, send(t, h, s, signEnvelope(t, newKey(t), s, nil)), http.StatusUnprocessableEntity, envelope.SignatureInvalid)
	wantCapture(t, send(t, h, s, signEnvelope(t, owner, s, nil)), http.StatusOK, "")
}

func TestDBA6Expired(t *testing.T) {
	pool := testPool(t)
	h := NewHandler(pool, discardLog(), nil)
	key := newKey(t)
	s := newSession(t, h, key)
	if _, err := pool.Exec(t.Context(), `UPDATE sessions SET expires_at = now() WHERE id = $1`, s.SessionID); err != nil {
		t.Fatal(err)
	}
	wantCapture(t, send(t, h, s, signEnvelope(t, key, s, nil)), http.StatusGone, sessionExpired)

	// The session may also expire between the lookup and the UPDATE.
	err := consumeSession(t.Context(), pool, s.SessionID)
	if code := recordError(&recorder{}, err); code != sessionExpired {
		t.Errorf("consume: got %s (%v)", code, err)
	}
	var consumed bool
	if err := pool.QueryRow(t.Context(), `SELECT consumed_at IS NOT NULL FROM sessions WHERE id = $1`, s.SessionID).Scan(&consumed); err != nil {
		t.Fatal(err)
	}
	if consumed {
		t.Error("expired session was consumed")
	}
}

func TestDBA7Simultaneous(t *testing.T) {
	const attempts = 50
	h := NewHandler(testPool(t), discardLog(), nil)
	key := newKey(t)
	s := newSession(t, h, key)
	signed := signEnvelope(t, key, s, nil)

	requests := make([]*http.Request, attempts)
	for i := range requests {
		requests[i] = captureRequest(t, s.SessionID, captureParts(signed, testImage))
	}
	responses := make([]*httptest.ResponseRecorder, attempts)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range attempts {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			responses[i] = serve(h, requests[i])
		}()
	}
	close(start)
	wg.Wait()

	accepted := 0
	for _, w := range responses {
		if w.Code == http.StatusOK {
			accepted++
			wantCapture(t, w, http.StatusOK, "")
			continue
		}
		wantCapture(t, w, http.StatusConflict, sessionUsed)
	}
	if accepted != 1 {
		t.Fatalf("accepted %d of %d, want exactly 1", accepted, attempts)
	}
}

func TestDBInvalidContentConsumes(t *testing.T) {
	h := NewHandler(testPool(t), discardLog(), nil)
	key := newKey(t)
	s := newSession(t, h, key)
	invalid := signEnvelope(t, key, s, func(content map[string]any) { content["v"] = 2 })
	wantCapture(t, send(t, h, s, invalid), http.StatusUnprocessableEntity, envelope.EnvelopeInvalid)
	wantCapture(t, send(t, h, s, signEnvelope(t, key, s, nil)), http.StatusConflict, sessionUsed)
}

func TestDBCleanup(t *testing.T) {
	pool := testPool(t)
	h := NewHandler(pool, discardLog(), nil)
	key := newKey(t)
	ages := map[string]bool{ // age -> kept
		"24 hours 1 minute":   false,
		"23 hours 59 minutes": true,
		"0 seconds":           true,
	}
	ids := map[string]string{}
	for age := range ages {
		s := newSession(t, h, key)
		ids[age] = s.SessionID
		if _, err := pool.Exec(t.Context(), `UPDATE sessions SET created_at = now() - $2::text::interval WHERE id = $1`, s.SessionID, age); err != nil {
			t.Fatal(err)
		}
	}
	if err := DeleteOldSessions(context.Background(), pool); err != nil {
		t.Fatal(err)
	}
	for age, kept := range ages {
		var exists bool
		if err := pool.QueryRow(t.Context(), `SELECT EXISTS (SELECT FROM sessions WHERE id = $1)`, ids[age]).Scan(&exists); err != nil {
			t.Fatal(err)
		}
		if exists != kept {
			t.Errorf("session aged %s: exists=%v, want %v", age, exists, kept)
		}
	}
}

func TestDBLogsHoldNoClientData(t *testing.T) {
	var logs bytes.Buffer
	h := NewHandler(testPool(t), slog.New(slog.NewJSONHandler(&logs, nil)), nil)
	key := newKey(t)

	valid := newSession(t, h, key)
	validEnvelope := signEnvelope(t, key, valid, nil)
	wantCapture(t, send(t, h, valid, validEnvelope), http.StatusOK, "")

	invalid := newSession(t, h, key)
	invalidEnvelope := signEnvelope(t, key, invalid, func(content map[string]any) { content["v"] = 2 })
	wantCapture(t, send(t, h, invalid, invalidEnvelope), http.StatusUnprocessableEntity, envelope.EnvelopeInvalid)

	if n := strings.Count(logs.String(), "\n"); n != 4 {
		t.Fatalf("got %d log lines, want 4:\n%s", n, &logs)
	}
	for name, secret := range map[string]string{
		"valid ID":         valid.SessionID,
		"invalid ID":       invalid.SessionID,
		"valid nonce":      valid.Nonce,
		"invalid nonce":    invalid.Nonce,
		"valid envelope":   validEnvelope,
		"invalid envelope": invalidEnvelope,
		"envelope header":  strings.Split(validEnvelope, ".")[0],
		"image":            imageMarker,
		"image in base64":  base64.StdEncoding.EncodeToString(testImage),
	} {
		if strings.Contains(logs.String(), secret) {
			t.Errorf("logs contain %s:\n%s", name, &logs)
		}
	}
}
