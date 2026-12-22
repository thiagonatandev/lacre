package api

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/thiagonatandev/lacre/server/internal/envelope"
)

func TestReadCaptureMeasurement(t *testing.T) {
	pad := func(size int) string {
		const value = `{"cameraKind":"physical"}`
		return value + strings.Repeat(" ", size-len(value))
	}
	tests := []struct {
		name, data string
		kind       string
		want       envelope.Code
	}{
		{"physical", `{"cameraKind":"physical"}`, "physical", ""},
		{"virtual", `{"cameraKind":"virtual"}`, "virtual", ""},
		{"unknown", `{"cameraKind":"unknown"}`, "unknown", ""},
		{"at the limit", pad(256), "physical", ""},
		{"one byte over", pad(257), "", envelope.PayloadTooLarge},
		{"empty", ``, "", requestInvalid},
		{"not JSON", `physical`, "", requestInvalid},
		{"null", `null`, "", requestInvalid},
		{"empty object", `{}`, "", requestInvalid},
		{"null kind", `{"cameraKind":null}`, "", requestInvalid},
		{"empty kind", `{"cameraKind":""}`, "", requestInvalid},
		{"other kind", `{"cameraKind":"Physical"}`, "", requestInvalid},
		{"number", `{"cameraKind":1}`, "", requestInvalid},
		{"unknown field", `{"cameraKind":"physical","x":1}`, "", requestInvalid},
		{"repeated field", `{"cameraKind":"physical","cameraKind":"physical"}`, "", requestInvalid},
		{"trailing data", `{"cameraKind":"physical"}{}`, "", requestInvalid},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			parts := append(captureParts("a.b.c", testImage), part{"measurement", []byte(tt.data)})
			sent, err := readCapture(captureRequest(t, someID, parts))
			if tt.want == "" {
				if err != nil || sent.cameraKind != tt.kind {
					t.Fatalf("got %+v, %v", sent, err)
				}
				return
			}
			if code := recordError(&recorder{}, err); err == nil || code != tt.want {
				t.Fatalf("got %v, want %s", err, tt.want)
			}
		})
	}

	sent, err := readCapture(captureRequest(t, someID, captureParts("a.b.c", testImage)))
	if err != nil || sent.cameraKind != "" {
		t.Fatalf("without the part: got %+v, %v", sent, err)
	}
	measurement := part{"measurement", []byte(`{"cameraKind":"physical"}`)}
	parts := append(captureParts("a.b.c", testImage), measurement, measurement)
	wantCapture(t, serve(handlerWithoutDB(), captureRequest(t, someID, parts)), http.StatusBadRequest, requestInvalid)
}

func TestDeleteMeasurementRefusals(t *testing.T) {
	tests := []struct {
		name, body string
		status     int
		code       envelope.Code
	}{
		{"empty", ``, 400, requestInvalid},
		{"no code", `{}`, 400, requestInvalid},
		{"null", `{"code":null}`, 400, requestInvalid},
		{"number", `{"code":1}`, 400, requestInvalid},
		{"unknown field", `{"code":"AAAAAAAAAAAAAAAAAAAAAA","x":1}`, 400, requestInvalid},
		{"too large", `{"code":"` + strings.Repeat("A", maxDeleteBodyBytes) + `"}`, 413, envelope.PayloadTooLarge},
		{"empty code", `{"code":""}`, 404, measurementNotFound},
		{"short code", `{"code":"AAAA"}`, 404, measurementNotFound},
		{"not base64url", `{"code":"++++++++++++++++++++++"}`, 404, measurementNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodPost, "/v1/measurements/delete", strings.NewReader(tt.body))
			wantCreateError(t, serve(handlerWithoutDB(), r), tt.status, tt.code)
		})
	}
}

func TestParseUserAgent(t *testing.T) {
	const webkit = "AppleWebKit/537.36 (KHTML, like Gecko) "
	tests := []struct {
		name, header, browser string
		major                 int // 0 means null
		os                    string
	}{
		{"Chrome on Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " + webkit + "Chrome/159.0.0.0 Safari/537.36", "chrome", 159, "windows"},
		{"Chrome on Android", "Mozilla/5.0 (Linux; Android 10; K) " + webkit + "Chrome/145.0.0.0 Mobile Safari/537.36", "chrome", 145, "android"},
		{"Chrome on iOS", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/145.0.7632.34 Mobile/15E148 Safari/604.1", "chrome", 145, "ios"},
		{"Headless Chrome", "Mozilla/5.0 (X11; Linux x86_64) " + webkit + "HeadlessChrome/161.0.0.0 Safari/537.36", "chrome", 161, "linux"},
		{"Chrome on ChromeOS", "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) " + webkit + "Chrome/145.0.0.0 Safari/537.36", "chrome", 145, "chromeos"},
		{"Edge", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " + webkit + "Chrome/145.0.0.0 Safari/537.36 Edg/144.0.0.0", "edge", 144, "windows"},
		{"Opera", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " + webkit + "Chrome/143.0.0.0 Safari/537.36 OPR/127.0.0.0", "opera", 127, "macos"},
		{"Samsung Internet", "Mozilla/5.0 (Linux; Android 10; K) " + webkit + "SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36", "samsung", 29, "android"},
		{"Firefox", "Mozilla/5.0 (X11; Linux x86_64; rv:147.0) Gecko/20100101 Firefox/147.0", "firefox", 147, "linux"},
		{"Safari", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Safari/605.1.15", "safari", 26, "macos"},
		{"Safari on iPad", "Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1", "safari", 26, "ios"},
		{"curl", "curl/8.5.0", "other", 0, "other"},
		{"empty", "", "other", 0, "other"},
		{"absurd version", "Mozilla/5.0 (Windows NT 10.0) Firefox/99999999999999999999", "other", 0, "windows"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := parseUserAgent(tt.header)
			major := 0
			if got.major != nil {
				major = *got.major
			}
			if got.browser != tt.browser || major != tt.major || got.os != tt.os {
				t.Fatalf("got %s %d on %s", got.browser, major, got.os)
			}
		})
	}
}

func TestStatic(t *testing.T) {
	parent := t.TempDir()
	dir := filepath.Join(parent, "public")
	for path, data := range map[string]string{
		filepath.Join(parent, "secret.txt"):       "outside",
		filepath.Join(dir, "index.html"):          "<!doctype html>home",
		filepath.Join(dir, "privacidade.html"):    "<!doctype html>privacy",
		filepath.Join(dir, "assets", "script.js"): "script",
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(filepath.Join(parent, "secret.txt"), filepath.Join(dir, "link.txt")); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	h := NewHandler(nil, discardLog(), root)

	tests := []struct {
		path        string
		status      int
		contentType string
		body        string
	}{
		{"/", 200, "text/html; charset=utf-8", "home"},
		{"/index.html", 200, "text/html; charset=utf-8", "home"},
		{"/privacidade.html", 200, "text/html; charset=utf-8", "privacy"},
		{"/assets/script.js", 200, "text/javascript; charset=utf-8", "script"},
		{"/assets", 404, "", ""},
		{"/assets/", 404, "", ""},
		{"/missing.html", 404, "", ""},
		{"/link.txt", 404, "", ""},
		{"/..%2fsecret.txt", 0, "", ""},
		{"/%2e%2e/secret.txt", 0, "", ""},
		{"/assets/..%2f..%2fsecret.txt", 0, "", ""},
		{"/index.html%00", 404, "", ""},
	}
	for _, tt := range tests {
		t.Run(tt.path, func(t *testing.T) {
			w := serve(h, httptest.NewRequest(http.MethodGet, tt.path, nil))
			if strings.Contains(w.Body.String(), "outside") || strings.Contains(w.Body.String(), "script.js") {
				t.Fatalf("leaked: %s", w.Body)
			}
			// 0 stands for any answer other than success: the mux may redirect.
			if tt.status == 0 {
				if w.Code == http.StatusOK {
					t.Fatalf("got 200 %s", w.Body)
				}
				return
			}
			if w.Code != tt.status {
				t.Fatalf("got %d, want %d", w.Code, tt.status)
			}
			if tt.status == 200 && (w.Header().Get("Content-Type") != tt.contentType || !strings.Contains(w.Body.String(), tt.body)) {
				t.Fatalf("got %s %s", w.Header().Get("Content-Type"), w.Body)
			}
			for name, want := range map[string]string{
				"Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
				"Permissions-Policy":      "camera=(self), microphone=(), geolocation=()",
				"Referrer-Policy":         "no-referrer",
				"X-Content-Type-Options":  "nosniff",
				"Cache-Control":           "no-store",
			} {
				if got := w.Header().Get(name); got != want {
					t.Errorf("%s: got %q", name, got)
				}
			}
		})
	}

	// The API keeps working next to the files, and there are none without a root.
	w := serve(h, httptest.NewRequest(http.MethodPost, "/v1/sessions", bytes.NewReader(nil)))
	wantCreateError(t, w, http.StatusBadRequest, requestInvalid)
	if w := serve(handlerWithoutDB(), httptest.NewRequest(http.MethodGet, "/", nil)); w.Code != http.StatusNotFound {
		t.Errorf("without a root: got %d", w.Code)
	}
}
