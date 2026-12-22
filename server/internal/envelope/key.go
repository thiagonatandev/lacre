package envelope

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"encoding/json"

	"github.com/go-jose/go-jose/v4"
)

// ParsePublicKey reads a session public key in JWK format. Only EC P-256
// public keys are accepted.
func ParsePublicKey(data []byte) (*ecdsa.PublicKey, error) {
	var jwk jose.JSONWebKey
	if err := json.Unmarshal(data, &jwk); err != nil {
		return nil, fail(PublicKeyInvalid, "parse JWK: %w", err)
	}
	// go-jose yields *ecdsa.PrivateKey when "d" is present, so private keys
	// fail this assertion.
	key, ok := jwk.Key.(*ecdsa.PublicKey)
	if !ok {
		return nil, fail(PublicKeyInvalid, "not an EC public key")
	}
	if key.Curve != elliptic.P256() {
		return nil, fail(PublicKeyInvalid, "curve is not P-256")
	}
	return key, nil
}
