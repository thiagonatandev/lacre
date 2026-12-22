package api

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"

	"github.com/jackc/pgx/v5/pgxpool"

	// Unlike encoding/json, this fork rejects duplicate keys.
	"github.com/go-jose/go-jose/v4/json"

	"github.com/thiagonatandev/lacre/server/internal/envelope"
)

const (
	maxDeleteBodyBytes = 4 * 1024
	deletionCodeBytes  = 16
)

// parseMeasurement reads the optional part whose presence means consent.
func parseMeasurement(data []byte) (cameraKind string, err error) {
	raw, err := singleField(data, "cameraKind")
	if err != nil {
		return "", err
	}
	if err := json.Unmarshal(raw, &cameraKind); err != nil {
		return "", fail(requestInvalid, "parse cameraKind: %w", err)
	}
	switch cameraKind {
	case "physical", "virtual", "unknown":
		return cameraKind, nil
	default:
		return "", fail(requestInvalid, "unknown cameraKind")
	}
}

// insertMeasurement stores the measurements of a valid capture and returns the
// code that deletes them. Only the hash of the code is stored.
func insertMeasurement(ctx context.Context, pool *pgxpool.Pool, cameraKind string, content *envelope.Content, client userAgent) (code string, err error) {
	secret := make([]byte, deletionCodeBytes)
	if _, err := rand.Read(secret); err != nil {
		return "", fmt.Errorf("generate deletion code: %w", err)
	}
	hash := sha256.Sum256(secret)
	_, err = pool.Exec(ctx, `
		INSERT INTO measurements (code_hash, camera_kind, response, environment, browser, browser_major, os)
		VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		hash[:], cameraKind, content.Response, content.Environment, client.browser, client.major, client.os)
	if err != nil {
		return "", fmt.Errorf("insert measurement: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(secret), nil
}

func (a *api) handleDeleteMeasurement(w http.ResponseWriter, r *http.Request) {
	if err := a.deleteMeasurement(w, r); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *api) deleteMeasurement(w http.ResponseWriter, r *http.Request) error {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxDeleteBodyBytes))
	if err != nil {
		return bodyError(err)
	}
	raw, err := singleField(body, "code")
	if err != nil {
		return err
	}
	var code string
	if err := json.Unmarshal(raw, &code); err != nil {
		return fail(requestInvalid, "parse code: %w", err)
	}
	secret, err := base64.RawURLEncoding.Strict().DecodeString(code)
	if err != nil || len(secret) != deletionCodeBytes {
		return fail(measurementNotFound, "malformed code")
	}
	hash := sha256.Sum256(secret)
	tag, err := a.pool.Exec(r.Context(), `DELETE FROM measurements WHERE code_hash = $1`, hash[:])
	if err != nil {
		return fmt.Errorf("delete measurement: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return fail(measurementNotFound, "no such measurement")
	}
	return nil
}

// DeleteOldMeasurements removes measurements more than 180 days old.
func DeleteOldMeasurements(ctx context.Context, pool *pgxpool.Pool) error {
	_, err := pool.Exec(ctx, `DELETE FROM measurements WHERE created_on < (now() AT TIME ZONE 'UTC')::date - 180`)
	if err != nil {
		return fmt.Errorf("delete old measurements: %w", err)
	}
	return nil
}
