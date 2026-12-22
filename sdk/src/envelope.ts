import { CompactSign } from "jose";

export const SDK_VERSION = "0.1.0";

export interface Requested {
  width: number;
  height: number;
  frameRate: number;
}

export interface Session {
  sessionId: string;
  nonce: string;
  challenge: { steps: Requested[] };
}

export interface Step {
  requested: Requested;
  outcome: "accepted" | "refused" | "timeout";
  obtained: { width: number; height: number; frameRate: number | null };
  switchMs: number | null;
  intervalMedianMs: number | null;
  intervalStdDevMs: number | null;
}

export interface Environment {
  sdkVersion: string;
  openMs: number | null;
  maxWidth: number | null;
  maxHeight: number | null;
  maxFrameRate: number | null;
  exposedControls: string[];
}

export interface Content {
  v: 1;
  sessionId: string;
  nonce: string;
  capture: { sha256: string; bytes: number; mime: "image/jpeg" };
  response: { steps: Step[] };
  environment: Environment;
}

export async function buildContent(
  session: Session,
  image: Blob,
  steps: Step[],
  environment: Environment,
): Promise<Content> {
  const digest = await crypto.subtle.digest("SHA-256", await image.arrayBuffer());
  const sha256 = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return {
    v: 1,
    sessionId: session.sessionId,
    nonce: session.nonce,
    capture: { sha256, bytes: image.size, mime: "image/jpeg" },
    response: { steps },
    environment,
  };
}

export function signContent(content: Content, privateKey: CryptoKey): Promise<string> {
  return new CompactSign(new TextEncoder().encode(JSON.stringify(content)))
    .setProtectedHeader({ alg: "ES256", typ: "lacre+jws" })
    .sign(privateKey);
}
