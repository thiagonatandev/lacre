// A client without a browser. It follows section 3 of docs/v1.md, but nothing
// it reports about a camera is true.
import { readFileSync } from "node:fs";
import { base64url, CompactSign, exportJWK, generateKeyPair } from "jose";
import { ORIGIN, ROOT } from "./server.ts";

export interface Resolution {
  width: number;
  height: number;
  frameRate: number;
}

export interface Session {
  sessionId: string;
  nonce: string;
  challenge: { steps: Resolution[] };
}

function readImage(vector: string): Uint8Array<ArrayBuffer> {
  const { imageBase64 } = JSON.parse(readFileSync(`${ROOT}/testvectors/${vector}.json`, "utf8")) as {
    imageBase64: string;
  };
  return Uint8Array.from(atob(imageBase64), (char) => char.charCodeAt(0));
}

/** Two synthetic 16x16 JPEGs with the same number of bytes. */
export const IMAGE = readImage("valid-all-accepted");
export const OTHER_IMAGE = readImage("a3-image-swapped-same-size");

export const newKeys = () => generateKeyPair("ES256");

export async function createSession(publicKey: CryptoKey): Promise<Session> {
  const { kty, crv, x, y } = await exportJWK(publicKey);
  const response = await fetch(`${ORIGIN}/v1/sessions`, {
    method: "POST",
    body: JSON.stringify({ publicKey: { kty, crv, x, y } }),
  });
  if (response.status !== 201) throw new Error(`creating a session answered ${response.status}`);
  return (await response.json()) as Session;
}

/** Content that answers the challenge as an ideal camera would. */
export async function makeContent(
  session: Session,
  { image = IMAGE, steps = session.challenge.steps } = {},
) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", image));
  return {
    v: 1,
    sessionId: session.sessionId,
    nonce: session.nonce,
    capture: {
      sha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(""),
      bytes: image.length,
      mime: "image/jpeg",
    },
    response: {
      steps: steps.map((step) => ({
        requested: step,
        outcome: "accepted",
        obtained: step,
        switchMs: 650,
        intervalMedianMs: 1000 / step.frameRate,
        intervalStdDevMs: 5,
      })),
    },
    environment: {
      sdkVersion: "0.1.0",
      openMs: 500,
      maxWidth: 1920,
      maxHeight: 1080,
      maxFrameRate: 30,
      exposedControls: ["brightness", "contrast"],
    },
  };
}

export function sign(content: object, privateKey: CryptoKey): Promise<string> {
  return new CompactSign(new TextEncoder().encode(JSON.stringify(content)))
    .setProtectedHeader({ alg: "ES256", typ: "lacre+jws" })
    .sign(privateKey);
}

/** Changes the signed content of an envelope and keeps its signature. */
export function alterContent(
  envelope: string,
  change: (content: Awaited<ReturnType<typeof makeContent>>) => void,
): string {
  const [header, payload, signature] = envelope.split(".");
  const content = JSON.parse(new TextDecoder().decode(base64url.decode(payload!)));
  change(content);
  return `${header}.${base64url.encode(JSON.stringify(content))}.${signature}`;
}

/** "200 valid", or the status and the reasons of a refusal. */
export function describeAnswer(status: number, body: unknown): string {
  const { integrity, origin, reasons } = body as {
    integrity: string;
    origin: string;
    reasons: string[];
  };
  if (origin !== "unverified") throw new Error(`the server answered with origin ${origin}`);
  if ((integrity === "valid") !== (reasons.length === 0)) {
    throw new Error(`the server answered ${integrity} with ${reasons.length} reasons`);
  }
  return `${status} ${integrity === "valid" ? "valid" : reasons.join(", ")}`;
}

export async function send(
  session: Session,
  envelope: string,
  image: Uint8Array<ArrayBuffer> | null = IMAGE,
): Promise<string> {
  const form = new FormData();
  form.append("envelope", envelope);
  if (image) form.append("image", new Blob([image]));
  const response = await fetch(`${ORIGIN}/v1/sessions/${session.sessionId}/capture`, {
    method: "POST",
    body: form,
  });
  return describeAnswer(response.status, await response.json());
}
