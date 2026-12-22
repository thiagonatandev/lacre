package envelope

import (
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"unicode/utf8"

	// Unlike encoding/json, this fork rejects duplicate keys.
	"github.com/go-jose/go-jose/v4/json"
)

const (
	stepCount    = 4
	maxDimension = 7680
	maxFrameRate = 240
	maxMillis    = 120_000
	maxControls  = 32
)

var (
	sha256Pattern  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	controlPattern = regexp.MustCompile(`^[A-Za-z]{1,64}$`)
)

// Content is the signed content of an envelope. Pointer fields are nil when
// the client sent null.
type Content struct {
	Version     int
	SessionID   string
	Nonce       string
	Capture     Capture
	Response    Response
	Environment Environment
}

type Capture struct {
	SHA256 string
	Bytes  int
	MIME   string
}

// The JSON names are used to store measurements.

type Response struct {
	Steps []Step `json:"steps"`
}

type Step struct {
	Requested        Requested `json:"requested"`
	Outcome          Outcome   `json:"outcome"`
	Obtained         Obtained  `json:"obtained"`
	SwitchMs         *float64  `json:"switchMs"`
	IntervalMedianMs *float64  `json:"intervalMedianMs"`
	IntervalStdDevMs *float64  `json:"intervalStdDevMs"`
}

type Outcome string

const (
	Accepted Outcome = "accepted"
	Refused  Outcome = "refused"
	Timeout  Outcome = "timeout"
)

type Requested struct {
	Width     int `json:"width"`
	Height    int `json:"height"`
	FrameRate int `json:"frameRate"`
}

type Obtained struct {
	Width     int      `json:"width"`
	Height    int      `json:"height"`
	FrameRate *float64 `json:"frameRate"`
}

type Environment struct {
	SDKVersion      string   `json:"sdkVersion"`
	OpenMs          *float64 `json:"openMs"`
	MaxWidth        *int     `json:"maxWidth"`
	MaxHeight       *int     `json:"maxHeight"`
	MaxFrameRate    *float64 `json:"maxFrameRate"`
	ExposedControls []string `json:"exposedControls"`
}

type field struct {
	name string
	dest any
}

// decodeObject requires data to be an object with exactly the given fields.
// null is accepted only for destinations that are themselves pointers. Struct
// decoding is not used because it cannot tell absent, null and zero apart.
func decodeObject(data []byte, fields ...field) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	for _, f := range fields {
		value, ok := raw[f.name]
		if !ok {
			return fmt.Errorf("%s is missing", f.name)
		}
		if string(value) == "null" {
			switch f.dest.(type) {
			case **int, **float64:
			default:
				return fmt.Errorf("%s is null", f.name)
			}
		}
		if err := json.Unmarshal(value, f.dest); err != nil {
			return fmt.Errorf("%s: %w", f.name, err)
		}
	}
	if len(raw) != len(fields) {
		return errors.New("unknown field")
	}
	return nil
}

func parseContent(data []byte) (*Content, error) {
	var c Content
	var capture, response, environment json.RawMessage
	err := decodeObject(data,
		field{"v", &c.Version},
		field{"sessionId", &c.SessionID},
		field{"nonce", &c.Nonce},
		field{"capture", &capture},
		field{"response", &response},
		field{"environment", &environment},
	)
	if err != nil {
		return nil, err
	}
	if c.Version != 1 {
		return nil, fmt.Errorf("v is %d", c.Version)
	}
	nonce, err := base64.RawURLEncoding.Strict().DecodeString(c.Nonce)
	if err != nil || len(nonce) != 32 {
		return nil, errors.New("nonce is not 32 bytes in base64url")
	}
	if c.Capture, err = parseCapture(capture); err != nil {
		return nil, fmt.Errorf("capture: %w", err)
	}
	if c.Response, err = parseResponse(response); err != nil {
		return nil, fmt.Errorf("response: %w", err)
	}
	if c.Environment, err = parseEnvironment(environment); err != nil {
		return nil, fmt.Errorf("environment: %w", err)
	}
	return &c, nil
}

func parseCapture(data []byte) (Capture, error) {
	var c Capture
	err := decodeObject(data,
		field{"sha256", &c.SHA256},
		field{"bytes", &c.Bytes},
		field{"mime", &c.MIME},
	)
	switch {
	case err != nil:
		return c, err
	case !sha256Pattern.MatchString(c.SHA256):
		return c, errors.New("sha256 is not 64 lowercase hex characters")
	case c.Bytes < 1 || c.Bytes > MaxImageBytes:
		return c, errors.New("bytes is out of range")
	case c.MIME != "image/jpeg":
		return c, errors.New("mime is not image/jpeg")
	}
	return c, nil
}

func parseResponse(data []byte) (Response, error) {
	var r Response
	var steps []json.RawMessage
	if err := decodeObject(data, field{"steps", &steps}); err != nil {
		return r, err
	}
	if len(steps) != stepCount {
		return r, fmt.Errorf("got %d steps", len(steps))
	}
	for i, raw := range steps {
		step, err := parseStep(raw)
		if err != nil {
			return r, fmt.Errorf("step %d: %w", i, err)
		}
		r.Steps = append(r.Steps, step)
	}
	return r, nil
}

func parseStep(data []byte) (Step, error) {
	var s Step
	var requested, obtained json.RawMessage
	err := decodeObject(data,
		field{"requested", &requested},
		field{"outcome", &s.Outcome},
		field{"obtained", &obtained},
		field{"switchMs", &s.SwitchMs},
		field{"intervalMedianMs", &s.IntervalMedianMs},
		field{"intervalStdDevMs", &s.IntervalStdDevMs},
	)
	if err != nil {
		return s, err
	}
	if s.Requested, err = parseRequested(requested); err != nil {
		return s, fmt.Errorf("requested: %w", err)
	}
	if s.Obtained, err = parseObtained(obtained); err != nil {
		return s, fmt.Errorf("obtained: %w", err)
	}
	switch s.Outcome {
	case Accepted:
	case Refused, Timeout:
		if s.SwitchMs != nil {
			return s, fmt.Errorf("switchMs is set on a %s step", s.Outcome)
		}
	default:
		return s, errors.New("unknown outcome")
	}
	for _, ms := range []*float64{s.SwitchMs, s.IntervalMedianMs, s.IntervalStdDevMs} {
		if ms != nil && !validMillis(*ms) {
			return s, errors.New("duration is out of range")
		}
	}
	return s, nil
}

func parseRequested(data []byte) (Requested, error) {
	var r Requested
	err := decodeObject(data,
		field{"width", &r.Width},
		field{"height", &r.Height},
		field{"frameRate", &r.FrameRate},
	)
	switch {
	case err != nil:
		return r, err
	case !validDimension(r.Width) || !validDimension(r.Height):
		return r, errors.New("resolution is out of range")
	case r.FrameRate != 15 && r.FrameRate != 30:
		return r, errors.New("frameRate is not 15 or 30")
	}
	return r, nil
}

func parseObtained(data []byte) (Obtained, error) {
	var o Obtained
	err := decodeObject(data,
		field{"width", &o.Width},
		field{"height", &o.Height},
		field{"frameRate", &o.FrameRate},
	)
	switch {
	case err != nil:
		return o, err
	case !validDimension(o.Width) || !validDimension(o.Height):
		return o, errors.New("resolution is out of range")
	case o.FrameRate != nil && !validFrameRate(*o.FrameRate):
		return o, errors.New("frameRate is out of range")
	}
	return o, nil
}

func parseEnvironment(data []byte) (Environment, error) {
	var e Environment
	err := decodeObject(data,
		field{"sdkVersion", &e.SDKVersion},
		field{"openMs", &e.OpenMs},
		field{"maxWidth", &e.MaxWidth},
		field{"maxHeight", &e.MaxHeight},
		field{"maxFrameRate", &e.MaxFrameRate},
		field{"exposedControls", &e.ExposedControls},
	)
	if err != nil {
		return e, err
	}
	if n := utf8.RuneCountInString(e.SDKVersion); n < 1 || n > 32 {
		return e, errors.New("sdkVersion length is out of range")
	}
	if e.OpenMs != nil && !validMillis(*e.OpenMs) {
		return e, errors.New("openMs is out of range")
	}
	for _, size := range []*int{e.MaxWidth, e.MaxHeight} {
		if size != nil && !validDimension(*size) {
			return e, errors.New("maximum resolution is out of range")
		}
	}
	if e.MaxFrameRate != nil && !validFrameRate(*e.MaxFrameRate) {
		return e, errors.New("maxFrameRate is out of range")
	}
	if len(e.ExposedControls) > maxControls {
		return e, errors.New("too many exposedControls")
	}
	for _, name := range e.ExposedControls {
		if !controlPattern.MatchString(name) {
			return e, errors.New("invalid name in exposedControls")
		}
	}
	return e, nil
}

func validDimension(n int) bool       { return n >= 1 && n <= maxDimension }
func validFrameRate(fps float64) bool { return fps > 0 && fps <= maxFrameRate }
func validMillis(ms float64) bool     { return ms >= 0 && ms <= maxMillis }
