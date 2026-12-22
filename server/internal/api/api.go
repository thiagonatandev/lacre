// Package api serves the LACRE v1 HTTP API specified in docs/v1.md.
package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"runtime/debug"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/thiagonatandev/lacre/server/internal/envelope"
)

const (
	requestInvalid  envelope.Code = "REQUEST_INVALID"
	sessionNotFound envelope.Code = "SESSION_NOT_FOUND"
	sessionExpired  envelope.Code = "SESSION_EXPIRED"
	sessionUsed     envelope.Code = "SESSION_USED"
	internal        envelope.Code = "INTERNAL"

	measurementNotFound envelope.Code = "MEASUREMENT_NOT_FOUND"
)

var statusByCode = map[envelope.Code]int{
	requestInvalid:             http.StatusBadRequest,
	envelope.PayloadTooLarge:   http.StatusRequestEntityTooLarge,
	sessionNotFound:            http.StatusNotFound,
	envelope.SignatureInvalid:  http.StatusUnprocessableEntity,
	sessionExpired:             http.StatusGone,
	sessionUsed:                http.StatusConflict,
	envelope.EnvelopeInvalid:   http.StatusUnprocessableEntity,
	envelope.ImageMismatch:     http.StatusUnprocessableEntity,
	envelope.ImageInvalid:      http.StatusUnprocessableEntity,
	envelope.ChallengeMismatch: http.StatusUnprocessableEntity,
	envelope.PublicKeyInvalid:  http.StatusUnprocessableEntity,
	measurementNotFound:        http.StatusNotFound,
	internal:                   http.StatusInternalServerError,
}

type api struct {
	pool *pgxpool.Pool
}

// NewHandler returns the handler for every route of the API and, unless static
// is nil, for the files under it.
func NewHandler(pool *pgxpool.Pool, log *slog.Logger, static *os.Root) http.Handler {
	a := &api{pool: pool}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(http.ResponseWriter, *http.Request) {})
	mux.HandleFunc("POST /v1/sessions", a.handleCreateSession)
	mux.HandleFunc("POST /v1/sessions/{id}/capture", a.handleCapture)
	mux.HandleFunc("POST /v1/measurements/delete", a.handleDeleteMeasurement)
	if static != nil {
		mux.HandleFunc("GET /", serveStatic(static))
	}
	return observe(mux, log)
}

func fail(code envelope.Code, format string, args ...any) error {
	return &envelope.Error{Code: code, Err: fmt.Errorf(format, args...)}
}

// bodyError classifies a failure to read the request body.
func bodyError(err error) error {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return fail(envelope.PayloadTooLarge, "body exceeds %d bytes", tooLarge.Limit)
	}
	return fail(requestInvalid, "read body: %w", err)
}

// recorder keeps what the request log needs. Every handler receives one.
type recorder struct {
	http.ResponseWriter
	status int
	code   envelope.Code
	cause  error
}

func (r *recorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

// recordError returns the code to send for err. Errors without a code are
// internal, and only their cause is logged: the others may hold client data.
func recordError(w http.ResponseWriter, err error) envelope.Code {
	rec := w.(*recorder)
	var coded *envelope.Error
	if errors.As(err, &coded) {
		rec.code = coded.Code
	} else {
		rec.code = internal
		rec.cause = err
	}
	return rec.code
}

func writeError(w http.ResponseWriter, err error) {
	code := recordError(w, err)
	writeJSON(w, statusByCode[code], map[string]envelope.Code{"error": code})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	// A failed write means the client is gone; there is nobody to tell.
	_ = json.NewEncoder(w).Encode(body)
}

func observe(next http.Handler, log *slog.Logger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		rec := &recorder{ResponseWriter: w, status: http.StatusOK}

		defer func() {
			// The panic value is not logged because it may hold client data.
			if v := recover(); v != nil {
				log.Error("panic", "method", r.Method, "route", r.Pattern,
					"type", fmt.Sprintf("%T", v), "stack", string(debug.Stack()))
				panic(http.ErrAbortHandler)
			}
		}()
		next.ServeHTTP(rec, r)

		attrs := []any{
			"method", r.Method,
			"route", r.Pattern,
			"status", rec.status,
			"code", rec.code,
			"duration", time.Since(start),
		}
		if rec.cause != nil {
			log.Error("request", append(attrs, "cause", rec.cause.Error())...)
			return
		}
		log.Info("request", attrs...)
	})
}
