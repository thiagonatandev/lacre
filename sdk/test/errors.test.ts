import { expect, it } from "vitest";
import { cameraError, isOverconstrained, LacreError } from "../src/errors";

it.each([
  ["NotAllowedError", "CAMERA_DENIED"],
  ["SecurityError", "CAMERA_DENIED"],
  ["NotFoundError", "CAMERA_UNAVAILABLE"],
  ["NotReadableError", "CAMERA_UNAVAILABLE"],
  ["AbortError", "CAMERA_UNAVAILABLE"],
  ["OverconstrainedError", "CAMERA_UNAVAILABLE"],
])("%s becomes %s", (name, code) => {
  const cause = new DOMException("message", name);
  const error = cameraError(cause);
  expect(error).toBeInstanceOf(LacreError);
  expect(error).toMatchObject({ code, cause });
});

it("treats anything else as an unavailable camera", () => {
  expect(cameraError(new TypeError("x")).code).toBe("CAMERA_UNAVAILABLE");
  expect(cameraError("not an error").code).toBe("CAMERA_UNAVAILABLE");
});

it("keeps a LacreError as it is", () => {
  const error = new LacreError("CAMERA_LOST", "message");
  expect(cameraError(error)).toBe(error);
});

it("only takes OverconstrainedError as a refusal", () => {
  expect(isOverconstrained(new DOMException("message", "OverconstrainedError"))).toBe(true);
  expect(isOverconstrained(new DOMException("message", "NotReadableError"))).toBe(false);
  expect(isOverconstrained(undefined)).toBe(false);
});
