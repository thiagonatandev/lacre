package envelope

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

type vector struct {
	ID      string `json:"id"`
	Session struct {
		SessionID string          `json:"sessionId"`
		Nonce     string          `json:"nonce"`
		PublicKey json.RawMessage `json:"publicKey"`
		Challenge struct {
			Steps []struct {
				Width     int `json:"width"`
				Height    int `json:"height"`
				FrameRate int `json:"frameRate"`
			} `json:"steps"`
		} `json:"challenge"`
	} `json:"session"`
	Envelope     string `json:"envelope"`
	Image        []byte `json:"imageBase64"`
	ExpectedCode *Code  `json:"expectedCode"`
}

func (v vector) session() Session {
	s := Session{ID: v.Session.SessionID, Nonce: v.Session.Nonce}
	for _, step := range v.Session.Challenge.Steps {
		s.Challenge = append(s.Challenge, Requested(step))
	}
	return s
}

func loadVectors(tb testing.TB) []vector {
	tb.Helper()
	paths, err := filepath.Glob("../../../testvectors/*.json")
	if err != nil {
		tb.Fatal(err)
	}
	if len(paths) == 0 {
		tb.Fatal("no test vectors found")
	}
	var vectors []vector
	for _, path := range paths {
		data, err := os.ReadFile(path)
		if err != nil {
			tb.Fatal(err)
		}
		var v vector
		if err := json.Unmarshal(data, &v); err != nil {
			tb.Fatalf("%s: %v", path, err)
		}
		vectors = append(vectors, v)
	}
	return vectors
}

func loadVector(tb testing.TB, id string) vector {
	tb.Helper()
	for _, v := range loadVectors(tb) {
		if v.ID == id {
			return v
		}
	}
	tb.Fatalf("vector %s not found", id)
	return vector{}
}

// codeOf returns "" for nil and fails on errors that carry no code.
func codeOf(tb testing.TB, err error) Code {
	tb.Helper()
	if err == nil {
		return ""
	}
	var e *Error
	if !errors.As(err, &e) {
		tb.Fatalf("error without code: %v", err)
	}
	return e.Code
}

func validate(tb testing.TB, v vector) error {
	tb.Helper()
	key, err := ParsePublicKey(v.Session.PublicKey)
	if err != nil {
		tb.Fatal(err)
	}
	if err := CheckLimits(int64(len(v.Envelope)), int64(len(v.Image))); err != nil {
		return err
	}
	content, err := VerifySignature(v.Envelope, key)
	if err != nil {
		return err
	}
	_, err = ValidateContent(content, v.session(), v.Image)
	return err
}

func TestVectors(t *testing.T) {
	for _, v := range loadVectors(t) {
		t.Run(v.ID, func(t *testing.T) {
			var want Code
			if v.ExpectedCode != nil {
				want = *v.ExpectedCode
			}
			err := validate(t, v)
			if got := codeOf(t, err); got != want {
				t.Fatalf("got %q, want %q (error: %v)", got, want, err)
			}
			t.Logf("code=%q error=%v", want, err)
		})
	}
}
