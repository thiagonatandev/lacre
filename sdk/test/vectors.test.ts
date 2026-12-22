import { compactVerify, importJWK, type JWK } from "jose";
import { describe, expect, it } from "vitest";
import packageJson from "../package.json";
import {
  buildContent,
  type Content,
  SDK_VERSION,
  type Session,
  signContent,
} from "../src/envelope";

interface Vector {
  id: string;
  session: Session & { publicKey: JWK };
  envelope: string;
  imageBase64: string;
  expectedCode: string | null;
}

const vectors = Object.values(
  import.meta.glob<Vector>("../../testvectors/*.json", { eager: true, import: "default" }),
);
const valid = vectors.filter((vector) => vector.expectedCode === null);

/** Replaces every value with its type; null keeps its own. */
function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shape);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shape(item)]));
  }
  return value === null ? null : typeof value;
}

async function verify(envelope: string, publicKey: JWK | CryptoKey) {
  const key = publicKey instanceof CryptoKey ? publicKey : await importJWK(publicKey, "ES256");
  const { payload, protectedHeader } = await compactVerify(envelope, key, {
    algorithms: ["ES256"],
  });
  const content = JSON.parse(new TextDecoder().decode(payload)) as Content;
  return { content, protectedHeader };
}

it("finds the valid vectors", () => {
  expect(valid.map((vector) => vector.id).sort()).toEqual([
    "valid-all-accepted",
    "valid-all-nullable-null",
    "valid-refused-and-timeout",
    "valid-rotated",
  ]);
});

describe.each(valid)("$id", ({ session, envelope, imageBase64 }) => {
  it("has a signature jose accepts", async () => {
    const { protectedHeader } = await verify(envelope, session.publicKey);
    expect(protectedHeader).toEqual({ alg: "ES256", typ: "lacre+jws" });
  });

  it("matches what the SDK builds and signs from the same data", async () => {
    const { content: expected } = await verify(envelope, session.publicKey);
    const image = new Blob([Uint8Array.from(atob(imageBase64), (c) => c.charCodeAt(0))]);
    const { publicKey, privateKey } = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    const built = await buildContent(
      session,
      image,
      expected.response.steps,
      expected.environment,
    );
    const { content, protectedHeader } = await verify(
      await signContent(built, privateKey),
      publicKey,
    );
    expect(protectedHeader).toEqual({ alg: "ES256", typ: "lacre+jws" });
    expect(shape(content)).toEqual(shape(expected));
    expect(content).toEqual(expected);
  });
});

it("reports the version of the package", () => {
  expect(SDK_VERSION).toBe(packageJson.version);
});
