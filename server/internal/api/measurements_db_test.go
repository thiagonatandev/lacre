package api

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/thiagonatandev/lacre/server/internal/envelope"
)

const testUserAgent = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36"

func consentingRequest(t *testing.T, s createdSession, signed string) *http.Request {
	t.Helper()
	parts := append(captureParts(signed, testImage), part{"measurement", []byte(`{"cameraKind":"virtual"}`)})
	r := captureRequest(t, s.SessionID, parts)
	r.Header.Set("User-Agent", testUserAgent)
	return r
}

// captureWithConsent returns the deletion code of a valid capture.
func captureWithConsent(t *testing.T, h http.Handler, key *ecdsa.PrivateKey) (createdSession, string) {
	t.Helper()
	s := newSession(t, h, key)
	w := serve(h, consentingRequest(t, s, signEnvelope(t, key, s, nil)))
	var result captureResult
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusOK || result.Integrity != "valid" {
		t.Fatalf("got %d %s", w.Code, w.Body)
	}
	if code, err := base64.RawURLEncoding.DecodeString(result.DeletionCode); err != nil || len(code) != 16 {
		t.Fatalf("deletion code %q", result.DeletionCode)
	}
	return s, result.DeletionCode
}

func countMeasurements(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM measurements`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func hashOf(t *testing.T, code string) []byte {
	t.Helper()
	secret, err := base64.RawURLEncoding.DecodeString(code)
	if err != nil {
		t.Fatal(err)
	}
	hash := sha256.Sum256(secret)
	return hash[:]
}

func deleteRequest(code string) *http.Request {
	return httptest.NewRequest(http.MethodPost, "/v1/measurements/delete", strings.NewReader(`{"code":"`+code+`"}`))
}

func TestDBNoConsentStoresNothing(t *testing.T) {
	pool := measurementsPool(t)
	h := NewHandler(pool, discardLog(), nil)
	key := newKey(t)
	before := countMeasurements(t, pool)
	s := newSession(t, h, key)
	wantCapture(t, send(t, h, s, signEnvelope(t, key, s, nil)), http.StatusOK, "")
	if after := countMeasurements(t, pool); after != before {
		t.Fatalf("rows went from %d to %d", before, after)
	}
}

func TestDBInvalidCaptureStoresNothing(t *testing.T) {
	pool := measurementsPool(t)
	h := NewHandler(pool, discardLog(), nil)
	key := newKey(t)
	before := countMeasurements(t, pool)

	s := newSession(t, h, key)
	invalid := signEnvelope(t, key, s, func(content map[string]any) { content["v"] = 2 })
	wantCapture(t, serve(h, consentingRequest(t, s, invalid)), http.StatusUnprocessableEntity, envelope.EnvelopeInvalid)
	s = newSession(t, h, key)
	wantCapture(t, serve(h, consentingRequest(t, s, signEnvelope(t, newKey(t), s, nil))), http.StatusUnprocessableEntity, envelope.SignatureInvalid)

	if after := countMeasurements(t, pool); after != before {
		t.Fatalf("rows went from %d to %d", before, after)
	}
}

func TestDBMalformedMeasurementDoesNotConsume(t *testing.T) {
	h := NewHandler(measurementsPool(t), discardLog(), nil)
	key := newKey(t)
	s := newSession(t, h, key)
	signed := signEnvelope(t, key, s, nil)
	parts := append(captureParts(signed, testImage), part{"measurement", []byte(`{}`)})
	wantCapture(t, serve(h, captureRequest(t, s.SessionID, parts)), http.StatusBadRequest, requestInvalid)
	wantCapture(t, send(t, h, s, signed), http.StatusOK, "")
}

func TestDBConsentStoresOnlyTheMeasurement(t *testing.T) {
	pool := measurementsPool(t)
	h := NewHandler(pool, discardLog(), nil)
	key := newKey(t)
	s, code := captureWithConsent(t, h, key)

	var row []byte
	err := pool.QueryRow(t.Context(), `SELECT to_jsonb(m) FROM measurements m WHERE code_hash = $1`, hashOf(t, code)).Scan(&row)
	if err != nil {
		t.Fatal(err)
	}
	var columns map[string]any
	if err := json.Unmarshal(row, &columns); err != nil {
		t.Fatal(err)
	}
	names := make([]string, 0, len(columns))
	for name := range columns {
		names = append(names, name)
	}
	slices.Sort(names)
	want := []string{"browser", "browser_major", "camera_kind", "code_hash", "created_on", "environment", "id", "os", "response"}
	if !slices.Equal(names, want) {
		t.Fatalf("columns %v", names)
	}
	if columns["camera_kind"] != "virtual" || columns["browser"] != "chrome" || columns["browser_major"] != 159.0 || columns["os"] != "android" {
		t.Errorf("row %s", row)
	}
	if date := columns["created_on"].(string); len(date) != len("2026-12-22") {
		t.Errorf("created_on holds more than a date: %s", date)
	}
	wantEnvironment := map[string]any{
		"sdkVersion": "0.1.0", "openMs": 533.0, "maxWidth": 1920.0, "maxHeight": 1080.0,
		"maxFrameRate": 30.0, "exposedControls": []any{"brightness"},
	}
	if !reflect.DeepEqual(columns["environment"], wantEnvironment) {
		t.Errorf("environment %v", columns["environment"])
	}
	response := columns["response"].(map[string]any)
	steps := response["steps"].([]any)
	if len(response) != 1 || len(steps) != 4 {
		t.Fatalf("response %v", response)
	}
	first := s.Challenge.Steps[0]
	size := map[string]any{"width": float64(first.Width), "height": float64(first.Height), "frameRate": float64(first.FrameRate)}
	wantStep := map[string]any{
		"requested": size, "outcome": "accepted", "obtained": size,
		"switchMs": 694.6, "intervalMedianMs": 33.3, "intervalStdDevMs": 6.1,
	}
	if !reflect.DeepEqual(steps[0], wantStep) {
		t.Errorf("step %v", steps[0])
	}

	var publicKey struct{ PublicKey struct{ X, Y string } }
	if err := json.Unmarshal(createBody(t, key), &publicKey); err != nil {
		t.Fatal(err)
	}
	secret, _ := base64.RawURLEncoding.DecodeString(code)
	imageHash := sha256.Sum256(testImage)
	for name, forbidden := range map[string]string{
		"session":              s.SessionID,
		"nonce":                s.Nonce,
		"key x":                publicKey.PublicKey.X,
		"key y":                publicKey.PublicKey.Y,
		"image hash":           hex.EncodeToString(imageHash[:]),
		"image":                imageMarker,
		"deletion code":        code,
		"deletion code in hex": hex.EncodeToString(secret),
		"User-Agent":           testUserAgent,
		"User-Agent fragment":  "Mozilla",
		"IP":                   "192.0.2.1", // httptest's client address
	} {
		if forbidden == "" || strings.Contains(string(row), forbidden) {
			t.Errorf("row holds the %s (%q): %s", name, forbidden, row)
		}
	}
}

func TestDBStorageFailureKeepsTheCaptureValid(t *testing.T) {
	pool := measurementsPool(t)
	config := pool.Config()
	config.ConnConfig.RuntimeParams["lock_timeout"] = "200ms"
	impatient, err := pgxpool.NewWithConfig(t.Context(), config)
	if err != nil {
		t.Fatal(err)
	}
	defer impatient.Close()

	var logs bytes.Buffer
	h := NewHandler(impatient, slog.New(slog.NewJSONHandler(&logs, nil)), nil)
	key := newKey(t)
	s := newSession(t, h, key)
	signed := signEnvelope(t, key, s, nil)

	// A locked table makes the INSERT fail without changing the schema.
	lock, err := pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Rollback(context.Background())
	if _, err := lock.Exec(t.Context(), `LOCK TABLE measurements IN ACCESS EXCLUSIVE MODE`); err != nil {
		t.Fatal(err)
	}
	wantCapture(t, serve(h, consentingRequest(t, s, signed)), http.StatusOK, "")
	if !strings.Contains(logs.String(), `"cause":"insert measurement: `) {
		t.Errorf("cause is not in the logs:\n%s", &logs)
	}
}

func TestDBDeleteMeasurementOnce(t *testing.T) {
	pool := measurementsPool(t)
	h := NewHandler(pool, discardLog(), nil)
	key := newKey(t)
	_, kept := captureWithConsent(t, h, key)
	_, code := captureWithConsent(t, h, key)

	w := serve(h, deleteRequest(code))
	if w.Code != http.StatusNoContent || w.Body.Len() != 0 {
		t.Fatalf("got %d %s", w.Code, w.Body)
	}
	wantCreateError(t, serve(h, deleteRequest(code)), http.StatusNotFound, measurementNotFound)

	var exists bool
	if err := pool.QueryRow(t.Context(), `SELECT EXISTS (SELECT FROM measurements WHERE code_hash = $1)`, hashOf(t, kept)).Scan(&exists); err != nil {
		t.Fatal(err)
	}
	if !exists {
		t.Error("another measurement was deleted")
	}
}

// At any moment, the local date differs from the UTC date in at least one of
// these zones, so a cutoff or a creation date in local time would fail.
func TestDBMeasurementCleanup(t *testing.T) {
	pool := measurementsPool(t)
	for _, zone := range []string{"UTC", "Etc/GMT-14", "Etc/GMT+12"} {
		t.Run(zone, func(t *testing.T) {
			config := pool.Config()
			config.ConnConfig.RuntimeParams["timezone"] = zone
			local, err := pgxpool.NewWithConfig(t.Context(), config)
			if err != nil {
				t.Fatal(err)
			}
			defer local.Close()
			testCleanup(t, local)
		})
	}
}

func testCleanup(t *testing.T, pool *pgxpool.Pool) {
	h := NewHandler(pool, discardLog(), nil)
	key := newKey(t)
	ages := map[int]bool{181: false, 180: true, 0: true} // days -> kept
	hashes := map[int][]byte{}
	for days := range ages {
		_, code := captureWithConsent(t, h, key)
		hashes[days] = hashOf(t, code)
		var today bool
		err := pool.QueryRow(t.Context(), `
			UPDATE measurements SET created_on = created_on - $2::int WHERE code_hash = $1
			RETURNING created_on + $2::int = (now() AT TIME ZONE 'UTC')::date`, hashes[days], days).Scan(&today)
		if err != nil {
			t.Fatal(err)
		}
		if !today {
			t.Error("created_on is not the UTC date")
		}
	}
	if err := DeleteOldMeasurements(t.Context(), pool); err != nil {
		t.Fatal(err)
	}
	for days, kept := range ages {
		var exists bool
		if err := pool.QueryRow(t.Context(), `SELECT EXISTS (SELECT FROM measurements WHERE code_hash = $1)`, hashes[days]).Scan(&exists); err != nil {
			t.Fatal(err)
		}
		if exists != kept {
			t.Errorf("%d days old: exists=%v, want %v", days, exists, kept)
		}
	}
}

func TestDBLogsHoldNoDeletionCode(t *testing.T) {
	var logs bytes.Buffer
	h := NewHandler(measurementsPool(t), slog.New(slog.NewJSONHandler(&logs, nil)), nil)
	_, code := captureWithConsent(t, h, newKey(t))
	serve(h, deleteRequest(code))
	serve(h, deleteRequest(code))
	if n := strings.Count(logs.String(), "\n"); n != 4 {
		t.Fatalf("got %d log lines, want 4:\n%s", n, &logs)
	}
	for name, forbidden := range map[string]string{
		"code":       code,
		"hash":       hex.EncodeToString(hashOf(t, code)),
		"User-Agent": "Mozilla",
	} {
		if strings.Contains(logs.String(), forbidden) {
			t.Errorf("logs contain the %s:\n%s", name, &logs)
		}
	}
}
