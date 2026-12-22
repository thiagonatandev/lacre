package api

import (
	"bytes"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/thiagonatandev/lacre/server/internal/envelope"
)

const someID = "7b1f3c52-4a0e-4d59-9a53-0f3c1f0c7f11"

// Requests in this file are refused before the database is needed.
func handlerWithoutDB() http.Handler { return NewHandler(nil, discardLog(), nil) }

func TestReadCaptureLimits(t *testing.T) {
	maxEnvelope := bytes.Repeat([]byte("a"), envelope.MaxEnvelopeBytes)
	maxImage := bytes.Repeat([]byte{1}, envelope.MaxImageBytes)
	tests := []struct {
		name            string
		envelope, image []byte
		want            envelope.Code
	}{
		{"both at limit", maxEnvelope, maxImage, ""},
		{"envelope one byte over", append(slices.Clone(maxEnvelope), 'a'), testImage, envelope.PayloadTooLarge},
		{"image one byte over", []byte("a"), append(slices.Clone(maxImage), 1), envelope.PayloadTooLarge},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := captureRequest(t, someID, captureParts(string(tt.envelope), tt.image))
			r.Body = http.MaxBytesReader(nil, r.Body, maxCaptureBodyBytes)
			sent, err := readCapture(r)
			if tt.want == "" {
				if err != nil {
					t.Fatal(err)
				}
				if sent.envelope != string(tt.envelope) || !bytes.Equal(sent.image, tt.image) {
					t.Fatal("parts were changed while reading")
				}
				return
			}
			var coded *envelope.Error
			if !errors.As(err, &coded) || coded.Code != tt.want {
				t.Fatalf("got %v, want %s", err, tt.want)
			}
		})
	}
}

func TestCaptureMultipart(t *testing.T) {
	env, img := part{"envelope", []byte("a.b.c")}, part{"image", testImage}
	tests := []struct {
		name  string
		parts []part
	}{
		{"no parts", nil},
		{"missing envelope", []part{img}},
		{"missing image", []part{env}},
		{"repeated envelope", []part{env, env, img}},
		{"repeated image", []part{env, img, img}},
		{"repeated empty image", []part{env, {"image", nil}, {"image", nil}}},
		{"unknown part", []part{env, img, {"extra", []byte("x")}}},
		{"unnamed part", []part{env, img, {"", []byte("x")}}},
		{"part name in another case", []part{{"Envelope", env.data}, img}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w := serve(handlerWithoutDB(), captureRequest(t, someID, tt.parts))
			wantCapture(t, w, http.StatusBadRequest, requestInvalid)
		})
	}
}

// Cuts a valid body at every byte. Only the line break after the last boundary
// is optional.
func TestCaptureTruncated(t *testing.T) {
	contentType, body := multipartBody(t, captureParts("a.b.c", testImage))
	end := len(bytes.TrimRight(body, "\r\n"))
	h := handlerWithoutDB()
	for n := range end {
		r := httptest.NewRequest(http.MethodPost, "/v1/sessions/"+someID+"/capture", bytes.NewReader(body[:n]))
		r.Header.Set("Content-Type", contentType)
		if w := serve(h, r); w.Code != http.StatusBadRequest {
			t.Fatalf("cut at byte %d of %d: got %d %s", n, end, w.Code, w.Body)
		}
	}
}

func TestCaptureNotMultipart(t *testing.T) {
	for _, contentType := range []string{"", "application/json", "multipart/form-data"} {
		r := httptest.NewRequest(http.MethodPost, "/v1/sessions/"+someID+"/capture", strings.NewReader("{}"))
		r.Header.Set("Content-Type", contentType)
		wantCapture(t, serve(handlerWithoutDB(), r), http.StatusBadRequest, requestInvalid)
	}
}

// Data outside the two parts counts towards the limit of the whole body.
func TestCaptureBodyLimit(t *testing.T) {
	contentType, body := multipartBody(t, captureParts("a.b.c", testImage))
	// Short lines, because the multipart reader refuses very long ones.
	padding := bytes.Repeat([]byte("padding\r\n"), maxCaptureBodyBytes/9+1)
	for name, full := range map[string][]byte{
		"before the parts": slices.Concat(padding, body),
		"after the parts":  slices.Concat(body, padding),
	} {
		t.Run(name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodPost, "/v1/sessions/"+someID+"/capture", bytes.NewReader(full))
			r.Header.Set("Content-Type", contentType)
			wantCapture(t, serve(handlerWithoutDB(), r), http.StatusRequestEntityTooLarge, envelope.PayloadTooLarge)
		})
	}
}

func TestCaptureIDIsNotUUID(t *testing.T) {
	for _, id := range []string{"1", "not-a-uuid", strings.ReplaceAll(someID, "-", ""), someID + "0", "%7B" + someID + "%7D"} {
		w := serve(handlerWithoutDB(), captureRequest(t, id, captureParts("a.b.c", testImage)))
		wantCapture(t, w, http.StatusNotFound, sessionNotFound)
	}
}

func TestCreateSessionRefusals(t *testing.T) {
	valid := string(createBody(t, newKey(t)))
	jwk := strings.TrimSuffix(strings.TrimPrefix(valid, `{"publicKey":`), `}`)
	pad := func(size int) string { return valid + strings.Repeat(" ", size-len(valid)) }

	if _, err := parseCreateBody([]byte(pad(maxSessionBodyBytes))); err != nil {
		t.Fatalf("valid body: %v", err)
	}

	tests := []struct {
		name, body string
		status     int
		code       envelope.Code
	}{
		{"one byte over the limit", pad(maxSessionBodyBytes + 1), 413, envelope.PayloadTooLarge},
		{"empty", ``, 400, requestInvalid},
		{"not JSON", `publicKey`, 400, requestInvalid},
		{"not an object", `[]`, 400, requestInvalid},
		{"null", `null`, 400, requestInvalid},
		{"publicKey missing", `{}`, 400, requestInvalid},
		{"publicKey null", `{"publicKey":null}`, 400, requestInvalid},
		{"publicKey in another case", `{"PublicKey":` + jwk + `}`, 400, requestInvalid},
		{"publicKey repeated", `{"publicKey":` + jwk + `,"publicKey":` + jwk + `}`, 400, requestInvalid},
		{"unknown field", `{"publicKey":` + jwk + `,"extra":1}`, 400, requestInvalid},
		{"trailing data", valid + `{}`, 400, requestInvalid},
		{"key is not an object", `{"publicKey":"x"}`, 422, envelope.PublicKeyInvalid},
		{"private key", `{"publicKey":` + strings.TrimSuffix(jwk, "}") + `,"d":"` + strings.Repeat("A", 43) + `"}}`, 422, envelope.PublicKeyInvalid},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodPost, "/v1/sessions", strings.NewReader(tt.body))
			wantCreateError(t, serve(handlerWithoutDB(), r), tt.status, tt.code)
		})
	}
}

func TestStoredKeyIsRebuilt(t *testing.T) {
	body := createBody(t, newKey(t))
	want, err := parseCreateBody(body)
	if err != nil {
		t.Fatal(err)
	}
	extended := bytes.Replace(body, []byte(`"kty"`), []byte(`"kid":"client text","ext":true,"key_ops":["verify"],"kty"`), 1)
	got, err := parseCreateBody(extended)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) || bytes.Contains(got, []byte("client text")) {
		t.Fatalf("got %s, want %s", got, want)
	}
}

func TestDrawChallenge(t *testing.T) {
	type resolution struct{ width, height int }
	want := []resolution{{320, 240}, {640, 480}, {1280, 720}, {1920, 1080}}
	first := map[resolution]bool{}
	rates := map[int]bool{}
	for range 500 {
		drawn, err := drawChallenge()
		if err != nil {
			t.Fatal(err)
		}
		var got []resolution
		for _, step := range drawn.Steps {
			if step.FrameRate != 15 && step.FrameRate != 30 {
				t.Fatalf("frame rate %d", step.FrameRate)
			}
			rates[step.FrameRate] = true
			got = append(got, resolution{step.Width, step.Height})
		}
		first[got[0]] = true
		slices.SortFunc(got, func(a, b resolution) int { return a.width - b.width })
		if !slices.Equal(got, want) {
			t.Fatalf("got resolutions %v", got)
		}
	}
	if len(first) != 4 || len(rates) != 2 {
		t.Fatalf("draw is not varied: first steps %v, frame rates %v", first, rates)
	}
}

func TestEveryCodeHasAStatus(t *testing.T) {
	want := map[envelope.Code]int{
		"REQUEST_INVALID": 400, "PAYLOAD_TOO_LARGE": 413, "SESSION_NOT_FOUND": 404,
		"SIGNATURE_INVALID": 422, "SESSION_EXPIRED": 410, "SESSION_USED": 409,
		"ENVELOPE_INVALID": 422, "IMAGE_MISMATCH": 422, "IMAGE_INVALID": 422,
		"CHALLENGE_MISMATCH": 422, "PUBLIC_KEY_INVALID": 422, "MEASUREMENT_NOT_FOUND": 404,
		"INTERNAL": 500,
	}
	if len(statusByCode) != len(want) {
		t.Fatalf("got %d codes, want %d", len(statusByCode), len(want))
	}
	for code, status := range want {
		if statusByCode[code] != status {
			t.Errorf("%s: got %d, want %d", code, statusByCode[code], status)
		}
	}
}

func TestHeadersAndRoutes(t *testing.T) {
	tests := []struct {
		method, path string
		status       int
	}{
		{"GET", "/healthz", 200},
		{"POST", "/v1/sessions", 400},
		{"GET", "/v1/sessions", 405},
		{"GET", "/unknown", 404},
	}
	for _, tt := range tests {
		w := serve(handlerWithoutDB(), httptest.NewRequest(tt.method, tt.path, nil))
		if w.Code != tt.status {
			t.Errorf("%s %s: got %d, want %d", tt.method, tt.path, w.Code, tt.status)
		}
		if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s %s: headers %v", tt.method, tt.path, w.Header())
		}
	}
}

func TestInternalError(t *testing.T) {
	// Nothing listens on port 1, so every query fails.
	pool, err := pgxpool.New(t.Context(), "postgres://lacre@127.0.0.1:1/lacre")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	var logs bytes.Buffer
	h := NewHandler(pool, slog.New(slog.NewJSONHandler(&logs, nil)), nil)

	w := serve(h, httptest.NewRequest(http.MethodPost, "/v1/sessions", bytes.NewReader(createBody(t, newKey(t)))))
	wantCreateError(t, w, http.StatusInternalServerError, internal)
	w = serve(h, captureRequest(t, someID, captureParts("a.b.c", testImage)))
	wantCapture(t, w, http.StatusInternalServerError, internal)

	if n := strings.Count(logs.String(), `"cause":"`); n != 2 {
		t.Errorf("got %d causes in the logs, want 2:\n%s", n, &logs)
	}
	if strings.Contains(logs.String(), someID) {
		t.Errorf("session ID in the logs:\n%s", &logs)
	}
}

func TestRequestLogFields(t *testing.T) {
	var logs bytes.Buffer
	h := NewHandler(nil, slog.New(slog.NewJSONHandler(&logs, nil)), nil)
	r := captureRequest(t, "client-text", captureParts("a.b.c", testImage))
	r.RemoteAddr = "203.0.113.7:1234"
	serve(h, r)
	line := logs.String()
	for _, want := range []string{`"method":"POST"`, `"route":"POST /v1/sessions/{id}/capture"`, `"status":404`, `"code":"SESSION_NOT_FOUND"`, `"duration":`} {
		if !strings.Contains(line, want) {
			t.Errorf("log lacks %s: %s", want, line)
		}
	}
	for _, secret := range []string{"client-text", "203.0.113.7", imageMarker} {
		if strings.Contains(line, secret) {
			t.Errorf("log contains %s: %s", secret, line)
		}
	}
}

func TestPanicIsLoggedWithoutItsValue(t *testing.T) {
	var logs bytes.Buffer
	h := observe(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("client data") }),
		slog.New(slog.NewJSONHandler(&logs, nil)))
	defer func() {
		if v := recover(); v != http.ErrAbortHandler {
			t.Errorf("recovered %v", v)
		}
		if !strings.Contains(logs.String(), `"msg":"panic"`) || strings.Contains(logs.String(), "client data") {
			t.Errorf("unexpected log: %s", &logs)
		}
	}()
	serve(h, httptest.NewRequest(http.MethodGet, "/", nil))
}
