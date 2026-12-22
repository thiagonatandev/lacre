package envelope

import "fmt"

// Code is a failure reason from section 3.6 of docs/v1.md.
type Code string

const (
	PayloadTooLarge   Code = "PAYLOAD_TOO_LARGE"
	SignatureInvalid  Code = "SIGNATURE_INVALID"
	EnvelopeInvalid   Code = "ENVELOPE_INVALID"
	ImageMismatch     Code = "IMAGE_MISMATCH"
	ImageInvalid      Code = "IMAGE_INVALID"
	ChallengeMismatch Code = "CHALLENGE_MISMATCH"
	PublicKeyInvalid  Code = "PUBLIC_KEY_INVALID"
)

// Error is returned by every exported function of this package. The wrapped
// error is meant for the server side, not for the client.
type Error struct {
	Code Code
	Err  error
}

func (e *Error) Error() string { return fmt.Sprintf("%s: %v", e.Code, e.Err) }

func (e *Error) Unwrap() error { return e.Err }

func fail(code Code, format string, args ...any) error {
	return &Error{Code: code, Err: fmt.Errorf(format, args...)}
}
