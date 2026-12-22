export type LacreErrorCode =
  | "INSECURE_CONTEXT"
  | "CAMERA_DENIED"
  | "CAMERA_UNAVAILABLE"
  | "CAMERA_LOST"
  | "PAGE_HIDDEN"
  | "BUSY"
  | "NETWORK_ERROR"
  | "SERVER_ERROR";

export class LacreError extends Error {
  override readonly name = "LacreError";

  constructor(
    readonly code: LacreErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "";
}

/** True when the camera refused the requested constraints. */
export function isOverconstrained(error: unknown): boolean {
  return errorName(error) === "OverconstrainedError";
}

/** Converts an error thrown by the browser's camera APIs. */
export function cameraError(error: unknown): LacreError {
  if (error instanceof LacreError) return error;
  const name = errorName(error);
  if (name === "NotAllowedError" || name === "SecurityError") {
    return new LacreError("CAMERA_DENIED", "Camera access was denied", { cause: error });
  }
  return new LacreError("CAMERA_UNAVAILABLE", "The camera could not be used", { cause: error });
}
