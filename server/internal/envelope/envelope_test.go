package envelope

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestCheckLimits(t *testing.T) {
	tests := []struct {
		name            string
		envelope, image int64
		want            Code
	}{
		{"both at limit", 32768, 2097152, ""},
		{"envelope one byte over", 32769, 1, PayloadTooLarge},
		{"image one byte over", 1, 2097153, PayloadTooLarge},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := codeOf(t, CheckLimits(tt.envelope, tt.image)); got != tt.want {
				t.Fatalf("got %q, want %q", got, tt.want)
			}
		})
	}
}

func TestParsePublicKey(t *testing.T) {
	// Published example keys: P-256 from RFC 7515 A.3, Ed25519 from RFC 8037 A.2.
	const (
		x = `"x":"f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU"`
		y = `"y":"x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0"`
		d = `"d":"jpsQnnGQmL-YBIffH1136cspYG6-0iY7X1fCE9-E9LI"`
	)
	tests := []struct {
		name, jwk string
		want      Code
	}{
		{"valid", `{"kty":"EC","crv":"P-256",` + x + `,` + y + `}`, ""},
		{"private key", `{"kty":"EC","crv":"P-256",` + x + `,` + y + `,` + d + `}`, PublicKeyInvalid},
		{"empty d", `{"kty":"EC","crv":"P-256",` + x + `,` + y + `,"d":""}`, PublicKeyInvalid},
		{"point off curve", `{"kty":"EC","crv":"P-256",` + x + `,"y":"f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU"}`, PublicKeyInvalid},
		{"short x", `{"kty":"EC","crv":"P-256","x":"AQ",` + y + `}`, PublicKeyInvalid},
		{"missing y", `{"kty":"EC","crv":"P-256",` + x + `}`, PublicKeyInvalid},
		{"P-256 point as P-384", `{"kty":"EC","crv":"P-384",` + x + `,` + y + `}`, PublicKeyInvalid},
		{"P-384", `{"kty":"EC","crv":"P-384","x":"` + p384X + `","y":"` + p384Y + `"}`, PublicKeyInvalid},
		{"Ed25519", `{"kty":"OKP","crv":"Ed25519","x":"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo"}`, PublicKeyInvalid},
		{"symmetric", `{"kty":"oct","k":"AAAA"}`, PublicKeyInvalid},
		{"null", `null`, PublicKeyInvalid},
		{"empty object", `{}`, PublicKeyInvalid},
		{"empty input", ``, PublicKeyInvalid},
		{"trailing data", `{"kty":"EC","crv":"P-256",` + x + `,` + y + `}{}`, PublicKeyInvalid},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			key, err := ParsePublicKey([]byte(tt.jwk))
			if got := codeOf(t, err); got != tt.want {
				t.Fatalf("got %q, want %q (error: %v)", got, tt.want, err)
			}
			if (key == nil) != (err != nil) {
				t.Fatalf("key=%v with err=%v", key, err)
			}
		})
	}
}

// validContent returns the vector and its signed content.
func validContent(tb testing.TB) (vector, []byte) {
	tb.Helper()
	v := loadVector(tb, "valid-all-accepted")
	key, err := ParsePublicKey(v.Session.PublicKey)
	if err != nil {
		tb.Fatal(err)
	}
	content, err := VerifySignature(v.Envelope, key)
	if err != nil {
		tb.Fatal(err)
	}
	return v, content
}

// edit replaces the value at a dotted path, or removes it when remove is set.
func edit(tb testing.TB, content []byte, path string, value any, remove bool) []byte {
	tb.Helper()
	var root map[string]any
	if err := json.Unmarshal(content, &root); err != nil {
		tb.Fatal(err)
	}
	parts := strings.Split(path, ".")
	object := root
	for _, part := range parts[:len(parts)-1] {
		if part == "step" {
			object = object["steps"].([]any)[0].(map[string]any)
		} else {
			object = object[part].(map[string]any)
		}
	}
	last := parts[len(parts)-1]
	if _, ok := object[last]; !ok {
		tb.Fatalf("path %s does not exist", path)
	}
	if remove {
		delete(object, last)
	} else {
		object[last] = value
	}
	out, err := json.Marshal(root)
	if err != nil {
		tb.Fatal(err)
	}
	return out
}

func TestValidContentIsTyped(t *testing.T) {
	v, content := validContent(t)
	c, err := ValidateContent(content, v.session(), v.Image)
	if err != nil {
		t.Fatal(err)
	}
	step := c.Response.Steps[0]
	if c.Version != 1 || c.SessionID != v.Session.SessionID || c.Capture.Bytes != len(v.Image) ||
		step.Requested != (Requested{1280, 720, 15}) || *step.SwitchMs != 694.6 ||
		*c.Environment.MaxWidth != 1920 || len(c.Environment.ExposedControls) != 2 {
		t.Fatalf("unexpected content: %+v", c)
	}
}

func TestFieldPresence(t *testing.T) {
	fields := []struct {
		path     string
		nullable bool
	}{
		{"v", false},
		{"sessionId", false},
		{"nonce", false},
		{"capture", false},
		{"capture.sha256", false},
		{"capture.bytes", false},
		{"capture.mime", false},
		{"response", false},
		{"response.steps", false},
		{"response.step.requested", false},
		{"response.step.requested.width", false},
		{"response.step.requested.height", false},
		{"response.step.requested.frameRate", false},
		{"response.step.outcome", false},
		{"response.step.obtained", false},
		{"response.step.obtained.width", false},
		{"response.step.obtained.height", false},
		{"response.step.obtained.frameRate", true},
		{"response.step.switchMs", true},
		{"response.step.intervalMedianMs", true},
		{"response.step.intervalStdDevMs", true},
		{"environment", false},
		{"environment.sdkVersion", false},
		{"environment.openMs", true},
		{"environment.maxWidth", true},
		{"environment.maxHeight", true},
		{"environment.maxFrameRate", true},
		{"environment.exposedControls", false},
	}
	v, content := validContent(t)
	for _, f := range fields {
		t.Run(f.path, func(t *testing.T) {
			_, err := ValidateContent(edit(t, content, f.path, nil, true), v.session(), v.Image)
			if got := codeOf(t, err); got != EnvelopeInvalid {
				t.Errorf("absent: got %q", got)
			}
			want := EnvelopeInvalid
			if f.nullable {
				want = ""
			}
			_, err = ValidateContent(edit(t, content, f.path, nil, false), v.session(), v.Image)
			if got := codeOf(t, err); got != want {
				t.Errorf("null: got %q, want %q", got, want)
			}
		})
	}
}

// TestFormatRules covers section 3.5. Values are raw JSON so that the exact
// number spelling is under test. Values that pass the format but fail a later
// step are expected to yield that later step's code.
func TestFormatRules(t *testing.T) {
	quote := func(s string) string { return `"` + s + `"` }
	list := func(n int, name string) string {
		return "[" + strings.TrimSuffix(strings.Repeat(quote(name)+",", n), ",") + "]"
	}
	tests := []struct {
		path, value string
		want        Code
	}{
		{"v", `0`, EnvelopeInvalid},
		{"v", `1.0`, EnvelopeInvalid},
		{"v", `"1"`, EnvelopeInvalid},

		{"nonce", quote(strings.Repeat("A", 42)), EnvelopeInvalid},
		{"nonce", quote(strings.Repeat("A", 43) + "="), EnvelopeInvalid},

		{"capture.sha256", quote(strings.Repeat("a", 64)), ImageMismatch},
		{"capture.sha256", quote(strings.Repeat("A", 64)), EnvelopeInvalid},
		{"capture.sha256", quote(strings.Repeat("a", 63)), EnvelopeInvalid},
		{"capture.sha256", quote(strings.Repeat("a", 65)), EnvelopeInvalid},

		{"capture.bytes", `0`, EnvelopeInvalid},
		{"capture.bytes", `1`, ImageMismatch},
		{"capture.bytes", `2097152`, ImageMismatch},
		{"capture.bytes", `2097153`, EnvelopeInvalid},
		{"capture.bytes", `301.0`, EnvelopeInvalid},
		{"capture.bytes", `301.5`, EnvelopeInvalid},
		{"capture.mime", `"image/png"`, EnvelopeInvalid},

		{"response.step.requested.width", `0`, EnvelopeInvalid},
		{"response.step.requested.width", `1`, ChallengeMismatch},
		{"response.step.requested.width", `7680`, ChallengeMismatch},
		{"response.step.requested.width", `7681`, EnvelopeInvalid},
		{"response.step.requested.height", `0`, EnvelopeInvalid},
		{"response.step.requested.height", `1`, ChallengeMismatch},
		{"response.step.requested.height", `7680`, ChallengeMismatch},
		{"response.step.requested.height", `7681`, EnvelopeInvalid},
		{"response.step.requested.frameRate", `30`, ChallengeMismatch},
		{"response.step.requested.frameRate", `0`, EnvelopeInvalid},
		{"response.step.requested.frameRate", `24`, EnvelopeInvalid},
		{"response.step.requested.frameRate", `15.0`, EnvelopeInvalid},

		{"response.step.outcome", `"ACCEPTED"`, EnvelopeInvalid},
		{"response.step.outcome", `""`, EnvelopeInvalid},

		{"response.step.obtained.width", `0`, EnvelopeInvalid},
		{"response.step.obtained.width", `1`, ChallengeMismatch},
		{"response.step.obtained.width", `7680`, ChallengeMismatch},
		{"response.step.obtained.width", `7681`, EnvelopeInvalid},
		{"response.step.obtained.width", `1280.0`, EnvelopeInvalid},
		{"response.step.obtained.width", `1.28e3`, EnvelopeInvalid},
		{"response.step.obtained.height", `0`, EnvelopeInvalid},
		{"response.step.obtained.height", `1`, ChallengeMismatch},
		{"response.step.obtained.height", `7680`, ChallengeMismatch},
		{"response.step.obtained.height", `7681`, EnvelopeInvalid},
		{"response.step.obtained.frameRate", `0`, EnvelopeInvalid},
		{"response.step.obtained.frameRate", `0.001`, ""},
		{"response.step.obtained.frameRate", `29.97`, ""},
		{"response.step.obtained.frameRate", `240`, ""},
		{"response.step.obtained.frameRate", `240.001`, EnvelopeInvalid},

		{"response.step.switchMs", `0`, ""},
		{"response.step.switchMs", `120000`, ""},
		{"response.step.switchMs", `-0.001`, EnvelopeInvalid},
		{"response.step.switchMs", `120000.001`, EnvelopeInvalid},
		{"response.step.switchMs", `1e999`, EnvelopeInvalid},
		{"response.step.intervalMedianMs", `0`, ""},
		{"response.step.intervalMedianMs", `120000`, ""},
		{"response.step.intervalMedianMs", `-0.001`, EnvelopeInvalid},
		{"response.step.intervalMedianMs", `120000.001`, EnvelopeInvalid},
		{"response.step.intervalStdDevMs", `0`, ""},
		{"response.step.intervalStdDevMs", `120000`, ""},
		{"response.step.intervalStdDevMs", `-0.001`, EnvelopeInvalid},
		{"response.step.intervalStdDevMs", `120000.001`, EnvelopeInvalid},

		{"environment.openMs", `0`, ""},
		{"environment.openMs", `120000`, ""},
		{"environment.openMs", `-0.001`, EnvelopeInvalid},
		{"environment.openMs", `120000.001`, EnvelopeInvalid},
		{"environment.maxWidth", `0`, EnvelopeInvalid},
		{"environment.maxWidth", `1`, ""},
		{"environment.maxWidth", `7680`, ""},
		{"environment.maxWidth", `7681`, EnvelopeInvalid},
		{"environment.maxHeight", `0`, EnvelopeInvalid},
		{"environment.maxHeight", `1`, ""},
		{"environment.maxHeight", `7680`, ""},
		{"environment.maxHeight", `7681`, EnvelopeInvalid},
		{"environment.maxFrameRate", `0`, EnvelopeInvalid},
		{"environment.maxFrameRate", `240`, ""},
		{"environment.maxFrameRate", `240.001`, EnvelopeInvalid},

		{"environment.sdkVersion", `""`, EnvelopeInvalid},
		{"environment.sdkVersion", quote(strings.Repeat("a", 32)), ""},
		{"environment.sdkVersion", quote(strings.Repeat("a", 33)), EnvelopeInvalid},
		{"environment.sdkVersion", quote(strings.Repeat("\U0001F600", 32)), ""},
		{"environment.sdkVersion", quote(strings.Repeat("\U0001F600", 33)), EnvelopeInvalid},

		{"environment.exposedControls", `[]`, ""},
		{"environment.exposedControls", `[null]`, EnvelopeInvalid},
		{"environment.exposedControls", `[""]`, EnvelopeInvalid},
		{"environment.exposedControls", `["white balance"]`, EnvelopeInvalid},
		{"environment.exposedControls", `["foco\u00e7"]`, EnvelopeInvalid},
		{"environment.exposedControls", list(32, "zoom"), ""},
		{"environment.exposedControls", list(33, "zoom"), EnvelopeInvalid},
		{"environment.exposedControls", list(1, strings.Repeat("a", 64)), ""},
		{"environment.exposedControls", list(1, strings.Repeat("a", 65)), EnvelopeInvalid},

		{"response.steps", `[null,null,null,null]`, EnvelopeInvalid},
	}
	v, content := validContent(t)
	for _, tt := range tests {
		t.Run(fmt.Sprintf("%s=%.40s", tt.path, tt.value), func(t *testing.T) {
			// json.Marshal compacts RawMessage but keeps number spelling.
			changed := edit(t, content, tt.path, json.RawMessage(tt.value), false)
			_, err := ValidateContent(changed, v.session(), v.Image)
			if got := codeOf(t, err); got != tt.want {
				t.Fatalf("got %q, want %q (error: %v)", got, tt.want, err)
			}
		})
	}
}

func TestFiveSteps(t *testing.T) {
	v, content := validContent(t)
	var steps struct {
		Response struct {
			Steps []json.RawMessage `json:"steps"`
		} `json:"response"`
	}
	if err := json.Unmarshal(content, &steps); err != nil {
		t.Fatal(err)
	}
	five := append(steps.Response.Steps, steps.Response.Steps[0])
	_, err := ValidateContent(edit(t, content, "response.steps", five, false), v.session(), v.Image)
	if got := codeOf(t, err); got != EnvelopeInvalid {
		t.Fatalf("got %q", got)
	}
}

func TestFieldNamesAreCaseSensitive(t *testing.T) {
	v, content := validContent(t)
	changed := bytes.Replace(content, []byte(`"openMs"`), []byte(`"OPENMS"`), 1)
	_, err := ValidateContent(changed, v.session(), v.Image)
	if got := codeOf(t, err); got != EnvelopeInvalid {
		t.Fatalf("got %q", got)
	}
}

// Steps 6, 7 and 8 must run in order: each case breaks two of them.
func TestStepOrder(t *testing.T) {
	v, content := validContent(t)
	otherChallenge := v.session()
	otherChallenge.Challenge[0].FrameRate = 30
	otherImage := bytes.Repeat([]byte{0}, len(v.Image))

	_, err := ValidateContent(edit(t, content, "v", 2, false), v.session(), otherImage)
	if got := codeOf(t, err); got != EnvelopeInvalid {
		t.Errorf("format before image: got %q", got)
	}
	_, err = ValidateContent(content, otherChallenge, otherImage)
	if got := codeOf(t, err); got != ImageMismatch {
		t.Errorf("image before challenge: got %q", got)
	}
}

// Coordinates of a valid P-384 public key.
const (
	p384X = "-jhfDUauI-ceoA5p0jBDqalNB3yIEJesI_BHmLGs-wCPL4sRVYkKilHoUSnlxD4Y"
	p384Y = "sOW0o7UvE0lZGCiYcDoVgIA6n0h0SxxtrUjy23bkNGujmgHs0PhWUSH7ZIILaDxq"
)
