package api

import (
	"io"
	"net/http"

	"github.com/thiagonatandev/lacre/server/internal/envelope"
)

// maxCaptureBodyBytes leaves 16 KB for multipart boundaries and part headers.
const maxCaptureBodyBytes = envelope.MaxEnvelopeBytes + envelope.MaxImageBytes + maxMeasurementBytes + 16*1024

const maxMeasurementBytes = 256

var partLimits = map[string]int64{
	"envelope":    envelope.MaxEnvelopeBytes,
	"image":       envelope.MaxImageBytes,
	"measurement": maxMeasurementBytes,
}

type captureResult struct {
	Integrity string          `json:"integrity"`
	Origin    string          `json:"origin"`
	Reasons   []envelope.Code `json:"reasons"`
	// Present only if a measurement was stored.
	DeletionCode string `json:"deletionCode,omitempty"`
}

type upload struct {
	envelope string
	image    []byte
	// Empty without consent to store the measurements.
	cameraKind string
}

func (a *api) handleCapture(w http.ResponseWriter, r *http.Request) {
	result := captureResult{Integrity: "valid", Origin: "unverified", Reasons: []envelope.Code{}}
	sent, content, err := a.capture(w, r)
	if err != nil {
		code := recordError(w, err)
		result.Integrity = "invalid"
		result.Reasons = append(result.Reasons, code)
		writeJSON(w, statusByCode[code], result)
		return
	}
	if sent.cameraKind != "" {
		result.DeletionCode, err = insertMeasurement(r.Context(), a.pool, sent.cameraKind, content, parseUserAgent(r.UserAgent()))
		if err != nil {
			// The capture is still valid; the failure only goes to the log.
			w.(*recorder).cause = err
		}
	}
	writeJSON(w, http.StatusOK, result)
}

// capture follows the order of section 3.4.
func (a *api) capture(w http.ResponseWriter, r *http.Request) (*upload, *envelope.Content, error) {
	r.Body = http.MaxBytesReader(w, r.Body, maxCaptureBodyBytes)
	sent, err := readCapture(r)
	if err != nil {
		return nil, nil, err
	}
	session, err := findSession(r.Context(), a.pool, r.PathValue("id"))
	if err != nil {
		return nil, nil, err
	}
	signed, err := envelope.VerifySignature(sent.envelope, session.publicKey)
	if err != nil {
		return nil, nil, err
	}
	if session.expired {
		return nil, nil, fail(sessionExpired, "session has expired")
	}
	if err := consumeSession(r.Context(), a.pool, session.ID); err != nil {
		return nil, nil, err
	}
	content, err := envelope.ValidateContent(signed, session.Session, sent.image)
	if err != nil {
		return nil, nil, err
	}
	return sent, content, nil
}

// readCapture streams the multipart body so that the image stays in memory:
// ParseMultipartForm and FormFile may write it to a temporary file.
func readCapture(r *http.Request) (*upload, error) {
	reader, err := r.MultipartReader()
	if err != nil {
		return nil, fail(requestInvalid, "open multipart: %w", err)
	}
	parts := map[string][]byte{}
	for {
		part, err := reader.NextPart()
		// Not errors.Is: a body cut between parts yields a wrapped io.EOF.
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, bodyError(err)
		}
		name := part.FormName()
		limit, known := partLimits[name]
		if _, seen := parts[name]; seen || !known {
			return nil, fail(requestInvalid, "repeated or unknown part")
		}
		// One byte past the limit is enough for the checks below to refuse it.
		data, err := io.ReadAll(io.LimitReader(part, limit+1))
		if err != nil {
			return nil, bodyError(err)
		}
		parts[name] = data
		if err := envelope.CheckLimits(int64(len(parts["envelope"])), int64(len(parts["image"]))); err != nil {
			return nil, err
		}
		if len(parts["measurement"]) > maxMeasurementBytes {
			return nil, fail(envelope.PayloadTooLarge, "measurement exceeds %d bytes", maxMeasurementBytes)
		}
	}
	sent := &upload{envelope: string(parts["envelope"]), image: parts["image"]}
	if parts["envelope"] == nil || parts["image"] == nil {
		return nil, fail(requestInvalid, "missing part")
	}
	if measurement := parts["measurement"]; measurement != nil {
		if sent.cameraKind, err = parseMeasurement(measurement); err != nil {
			return nil, err
		}
	}
	// Applies the body limit to whatever follows the last boundary.
	if _, err := io.Copy(io.Discard, r.Body); err != nil {
		return nil, bodyError(err)
	}
	return sent, nil
}
