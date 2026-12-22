package api

import (
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"io"
	"math/big"
	"net/http"

	"github.com/go-jose/go-jose/v4"
	// Unlike encoding/json, this fork rejects duplicate keys.
	"github.com/go-jose/go-jose/v4/json"

	"github.com/thiagonatandev/lacre/server/internal/envelope"
)

const (
	maxSessionBodyBytes = 4 * 1024

	// RFC 3339 in UTC with milliseconds, as in section 3.1.
	expiresAtLayout = "2006-01-02T15:04:05.000Z"
)

// challengeStep has the same fields as envelope.Requested, plus JSON names for
// the response and the database.
type challengeStep struct {
	Width     int `json:"width"`
	Height    int `json:"height"`
	FrameRate int `json:"frameRate"`
}

type challenge struct {
	Steps []challengeStep `json:"steps"`
}

type createdSession struct {
	SessionID string    `json:"sessionId"`
	Nonce     string    `json:"nonce"`
	ExpiresAt string    `json:"expiresAt"`
	Challenge challenge `json:"challenge"`
}

func (a *api) handleCreateSession(w http.ResponseWriter, r *http.Request) {
	session, err := a.createSession(w, r)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, session)
}

func (a *api) createSession(w http.ResponseWriter, r *http.Request) (*createdSession, error) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxSessionBodyBytes))
	if err != nil {
		return nil, bodyError(err)
	}
	publicKey, err := parseCreateBody(body)
	if err != nil {
		return nil, err
	}
	drawn, err := drawChallenge()
	if err != nil {
		return nil, err
	}
	nonceBytes := make([]byte, 32)
	if _, err := rand.Read(nonceBytes); err != nil {
		return nil, fmt.Errorf("generate nonce: %w", err)
	}
	nonce := base64.RawURLEncoding.EncodeToString(nonceBytes)

	id, expiresAt, err := insertSession(r.Context(), a.pool, nonce, publicKey, drawn)
	if err != nil {
		return nil, err
	}
	return &createdSession{
		SessionID: id,
		Nonce:     nonce,
		ExpiresAt: expiresAt.UTC().Format(expiresAtLayout),
		Challenge: drawn,
	}, nil
}

// parseCreateBody returns the public key as a JWK rebuilt from the parsed key,
// so nothing else the client sent is stored.
func parseCreateBody(body []byte) ([]byte, error) {
	raw, err := singleField(body, "publicKey")
	if err != nil {
		return nil, err
	}
	key, err := envelope.ParsePublicKey(raw)
	if err != nil {
		return nil, err
	}
	jwk, err := jose.JSONWebKey{Key: key}.MarshalJSON()
	if err != nil {
		return nil, fmt.Errorf("serialize public key: %w", err)
	}
	return jwk, nil
}

// singleField returns the value of name from an object that must have that field,
// not null, and nothing else.
func singleField(data []byte, name string) (json.RawMessage, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, fail(requestInvalid, "parse object: %w", err)
	}
	raw, ok := fields[name]
	if !ok || string(raw) == "null" || len(fields) != 1 {
		return nil, fail(requestInvalid, "object must have %s and nothing else", name)
	}
	return raw, nil
}

// drawChallenge shuffles the four resolutions and draws a frame rate for each.
func drawChallenge() (challenge, error) {
	steps := []challengeStep{
		{Width: 1280, Height: 720},
		{Width: 320, Height: 240},
		{Width: 1920, Height: 1080},
		{Width: 640, Height: 480},
	}
	frameRates := []int{15, 30}
	for i := range steps {
		j, err := randomInt(len(steps) - i)
		if err != nil {
			return challenge{}, err
		}
		steps[i], steps[i+j] = steps[i+j], steps[i]

		f, err := randomInt(len(frameRates))
		if err != nil {
			return challenge{}, err
		}
		steps[i].FrameRate = frameRates[f]
	}
	return challenge{Steps: steps}, nil
}

// randomInt returns a uniform value in [0, n).
func randomInt(n int) (int, error) {
	v, err := rand.Int(rand.Reader, big.NewInt(int64(n)))
	if err != nil {
		return 0, fmt.Errorf("draw challenge: %w", err)
	}
	return int(v.Int64()), nil
}
