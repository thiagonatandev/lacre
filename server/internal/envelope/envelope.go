// Package envelope validates LACRE v1 capture envelopes as specified in
// docs/v1.md. It performs no I/O and does not read the clock.
//
// Callers run CheckLimits, VerifySignature and ValidateContent in that order.
// The session is consumed between the last two.
package envelope

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/sha256"
	"encoding/hex"

	"github.com/go-jose/go-jose/v4"
)

const (
	MaxEnvelopeBytes = 32 * 1024
	MaxImageBytes    = 2 * 1024 * 1024

	envelopeType = "lacre+jws"
)

var jpegPrefix = []byte{0xFF, 0xD8, 0xFF}

// Session is the server-side state an envelope is checked against.
type Session struct {
	ID        string
	Nonce     string
	Challenge []Requested
}

// CheckLimits checks the envelope and image sizes, in bytes.
func CheckLimits(envelopeSize, imageSize int64) error {
	if envelopeSize > MaxEnvelopeBytes {
		return fail(PayloadTooLarge, "envelope has %d bytes", envelopeSize)
	}
	if imageSize > MaxImageBytes {
		return fail(PayloadTooLarge, "image has %d bytes", imageSize)
	}
	return nil
}

// VerifySignature checks the compact JWS against the session key and returns
// the signed content. The content is authentic but not yet validated.
func VerifySignature(envelope string, key *ecdsa.PublicKey) ([]byte, error) {
	jws, err := jose.ParseSignedCompact(envelope, []jose.SignatureAlgorithm{jose.ES256})
	if err != nil {
		return nil, fail(SignatureInvalid, "parse JWS: %w", err)
	}
	content, err := jws.Verify(key)
	if err != nil {
		return nil, fail(SignatureInvalid, "verify JWS: %w", err)
	}
	// go-jose does not check typ.
	if typ := jws.Signatures[0].Protected.ExtraHeaders[jose.HeaderType]; typ != envelopeType {
		return nil, fail(SignatureInvalid, "typ is %v", typ)
	}
	return content, nil
}

// ValidateContent runs steps 6, 7 and 8 of section 3.4 on content returned by
// VerifySignature.
func ValidateContent(content []byte, session Session, image []byte) (*Content, error) {
	c, err := parseContent(content)
	if err != nil {
		return nil, fail(EnvelopeInvalid, "%w", err)
	}
	if c.SessionID != session.ID {
		return nil, fail(EnvelopeInvalid, "sessionId belongs to another session")
	}
	if c.Nonce != session.Nonce {
		return nil, fail(EnvelopeInvalid, "nonce belongs to another session")
	}
	if err := checkImage(c.Capture, image); err != nil {
		return nil, err
	}
	if err := checkChallenge(c.Response.Steps, session.Challenge); err != nil {
		return nil, err
	}
	return c, nil
}

func checkImage(capture Capture, image []byte) error {
	if len(image) != capture.Bytes {
		return fail(ImageMismatch, "image has %d bytes, signed %d", len(image), capture.Bytes)
	}
	sum := sha256.Sum256(image)
	if hex.EncodeToString(sum[:]) != capture.SHA256 {
		return fail(ImageMismatch, "image hash differs from the signed one")
	}
	if !bytes.HasPrefix(image, jpegPrefix) {
		return fail(ImageInvalid, "image is not a JPEG")
	}
	return nil
}

func checkChallenge(steps []Step, challenge []Requested) error {
	if len(steps) != len(challenge) {
		return fail(ChallengeMismatch, "got %d steps, drew %d", len(steps), len(challenge))
	}
	for i, step := range steps {
		if step.Requested != challenge[i] {
			return fail(ChallengeMismatch, "step %d is not the drawn one", i)
		}
		if step.Outcome != Accepted {
			continue
		}
		want, got := step.Requested, step.Obtained
		same := got.Width == want.Width && got.Height == want.Height
		rotated := got.Width == want.Height && got.Height == want.Width
		if !same && !rotated {
			return fail(ChallengeMismatch, "step %d obtained %dx%d", i, got.Width, got.Height)
		}
	}
	return nil
}
