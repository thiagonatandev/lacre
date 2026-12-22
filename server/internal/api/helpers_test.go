package api

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-jose/go-jose/v4"

	"github.com/thiagonatandev/lacre/server/internal/envelope"
)

const imageMarker = "synthetic-image-marker"

// testImage only has the leading bytes of a JPEG, which is all that is checked.
var testImage = []byte("\xff\xd8\xff" + imageMarker)

func discardLog() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

func newKey(t *testing.T) *ecdsa.PrivateKey {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func createBody(t *testing.T, key *ecdsa.PrivateKey) []byte {
	t.Helper()
	body, err := json.Marshal(map[string]any{"publicKey": jose.JSONWebKey{Key: &key.PublicKey}})
	if err != nil {
		t.Fatal(err)
	}
	return body
}

// signEnvelope answers every step of the session as accepted. change may be nil.
func signEnvelope(t *testing.T, key *ecdsa.PrivateKey, s createdSession, change func(content map[string]any)) string {
	t.Helper()
	var steps []any
	for _, step := range s.Challenge.Steps {
		steps = append(steps, map[string]any{
			"requested":        step,
			"outcome":          "accepted",
			"obtained":         step,
			"switchMs":         694.6,
			"intervalMedianMs": 33.3,
			"intervalStdDevMs": 6.1,
		})
	}
	sum := sha256.Sum256(testImage)
	content := map[string]any{
		"v":         1,
		"sessionId": s.SessionID,
		"nonce":     s.Nonce,
		"capture": map[string]any{
			"sha256": hex.EncodeToString(sum[:]),
			"bytes":  len(testImage),
			"mime":   "image/jpeg",
		},
		"response": map[string]any{"steps": steps},
		"environment": map[string]any{
			"sdkVersion":      "0.1.0",
			"openMs":          533,
			"maxWidth":        1920,
			"maxHeight":       1080,
			"maxFrameRate":    30,
			"exposedControls": []string{"brightness"},
		},
	}
	if change != nil {
		change(content)
	}
	payload, err := json.Marshal(content)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := jose.NewSigner(
		jose.SigningKey{Algorithm: jose.ES256, Key: key},
		(&jose.SignerOptions{}).WithType("lacre+jws"),
	)
	if err != nil {
		t.Fatal(err)
	}
	jws, err := signer.Sign(payload)
	if err != nil {
		t.Fatal(err)
	}
	signed, err := jws.CompactSerialize()
	if err != nil {
		t.Fatal(err)
	}
	return signed
}

type part struct {
	name string
	data []byte
}

func captureParts(signed string, image []byte) []part {
	return []part{{"envelope", []byte(signed)}, {"image", image}}
}

func multipartBody(t *testing.T, parts []part) (contentType string, body []byte) {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for _, p := range parts {
		w, err := mw.CreateFormField(p.name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(p.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	return mw.FormDataContentType(), buf.Bytes()
}

func captureRequest(t *testing.T, id string, parts []part) *http.Request {
	t.Helper()
	contentType, body := multipartBody(t, parts)
	r := httptest.NewRequest(http.MethodPost, "/v1/sessions/"+id+"/capture", bytes.NewReader(body))
	r.Header.Set("Content-Type", contentType)
	return r
}

func serve(h http.Handler, r *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

// wantCapture compares the whole response. An empty code means success.
func wantCapture(t *testing.T, w *httptest.ResponseRecorder, status int, code envelope.Code) {
	t.Helper()
	want := `{"integrity":"valid","origin":"unverified","reasons":[]}` + "\n"
	if code != "" {
		want = `{"integrity":"invalid","origin":"unverified","reasons":["` + string(code) + `"]}` + "\n"
	}
	if w.Code != status || w.Body.String() != want {
		t.Fatalf("got %d %s, want %d %s", w.Code, w.Body, status, want)
	}
}

func wantCreateError(t *testing.T, w *httptest.ResponseRecorder, status int, code envelope.Code) {
	t.Helper()
	want := `{"error":"` + string(code) + `"}` + "\n"
	if w.Code != status || w.Body.String() != want {
		t.Fatalf("got %d %s, want %d %s", w.Code, w.Body, status, want)
	}
}
