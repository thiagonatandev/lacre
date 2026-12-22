import type { Requested, Session } from "./envelope";
import { LacreError } from "./errors";

/** Codes of section 3.6 of docs/v1.md that a refused capture can carry. */
export type Reason =
  | "REQUEST_INVALID"
  | "PAYLOAD_TOO_LARGE"
  | "SESSION_NOT_FOUND"
  | "SIGNATURE_INVALID"
  | "SESSION_EXPIRED"
  | "SESSION_USED"
  | "ENVELOPE_INVALID"
  | "IMAGE_MISMATCH"
  | "IMAGE_INVALID"
  | "CHALLENGE_MISMATCH";

export interface CaptureResult {
  integrity: "valid" | "invalid";
  /** Always "unverified" in v1: intact does not mean it came from a real camera. */
  origin: "unverified";
  reasons: Reason[];
  /** Present only if a measurement was stored. It cannot be recovered. */
  deletionCode?: string;
}

export interface MeasurementConsent {
  /** What the person says about the camera in use. */
  cameraKind: "physical" | "virtual" | "unknown";
}

const REQUEST_TIMEOUT_MS = 30_000;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isRequested(value: unknown): value is Requested {
  return (
    isObject(value) &&
    typeof value.width === "number" &&
    typeof value.height === "number" &&
    typeof value.frameRate === "number"
  );
}

function isSession(value: unknown): value is Session {
  return (
    isObject(value) &&
    typeof value.sessionId === "string" &&
    typeof value.nonce === "string" &&
    isObject(value.challenge) &&
    Array.isArray(value.challenge.steps) &&
    value.challenge.steps.every(isRequested)
  );
}

function isCaptureResult(value: unknown): value is CaptureResult {
  return (
    isObject(value) &&
    (value.integrity === "valid" || value.integrity === "invalid") &&
    value.origin === "unverified" &&
    Array.isArray(value.reasons) &&
    value.reasons.every((reason) => typeof reason === "string") &&
    (value.deletionCode === undefined || typeof value.deletionCode === "string")
  );
}

/** Sends one POST, never retried: a lost response may hide a consumed session. */
async function post(
  baseUrl: string,
  path: string,
  init: RequestInit,
): Promise<{ status: number; body: unknown }> {
  const cancel = new AbortController();
  const onAbort = () => cancel.abort();
  const timer = setTimeout(onAbort, REQUEST_TIMEOUT_MS);
  init.signal?.addEventListener("abort", onAbort);
  let status: number;
  let text: string;
  try {
    init.signal?.throwIfAborted();
    const response = await fetch(baseUrl.replace(/\/+$/, "") + path, {
      ...init,
      method: "POST",
      signal: cancel.signal,
    });
    status = response.status;
    text = await response.text();
  } catch (error) {
    if (init.signal?.aborted) throw init.signal.reason;
    throw new LacreError("NETWORK_ERROR", "The server could not be reached", { cause: error });
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort", onAbort);
  }
  if (text === "") return { status, body: undefined };
  try {
    return { status, body: JSON.parse(text) };
  } catch (error) {
    throw unexpected(status, error);
  }
}

function unexpected(status: number, cause?: unknown): LacreError {
  return new LacreError("SERVER_ERROR", `Unexpected server response (HTTP ${status})`, { cause });
}

export async function createSession(
  baseUrl: string,
  publicKey: CryptoKey,
  signal: AbortSignal,
): Promise<Session> {
  const { kty, crv, x, y } = await crypto.subtle.exportKey("jwk", publicKey);
  const { status, body } = await post(baseUrl, "/v1/sessions", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey: { kty, crv, x, y } }),
    signal,
  });
  if (status !== 201 || !isSession(body)) throw unexpected(status);
  return body;
}

export async function sendCapture(
  baseUrl: string,
  sessionId: string,
  envelope: string,
  image: Blob,
  measurement?: MeasurementConsent,
): Promise<CaptureResult> {
  const form = new FormData();
  form.append("envelope", envelope);
  form.append("image", image);
  if (measurement) {
    form.append("measurement", JSON.stringify({ cameraKind: measurement.cameraKind }));
  }
  const path = `/v1/sessions/${encodeURIComponent(sessionId)}/capture`;
  const { status, body } = await post(baseUrl, path, { body: form });
  // A 5xx is a server failure, not a verdict on the capture.
  if (status >= 500 || !isCaptureResult(body)) throw unexpected(status);
  return body;
}

/**
 * Deletes a stored measurement. Returns false if no measurement has this code,
 * which is also the case after it was deleted.
 */
export async function deleteMeasurement(
  code: string,
  { baseUrl = "" }: { baseUrl?: string } = {},
): Promise<boolean> {
  const { status } = await post(baseUrl, "/v1/measurements/delete", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (status === 204) return true;
  if (status === 404) return false;
  throw unexpected(status);
}
