import { randomBytes, randomUUID, createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { CompactSign, base64url, exportJWK, generateKeyPair } from "jose";

const OUT_DIR = new URL("../", import.meta.url);
const HEADER = { alg: "ES256", typ: "lacre+jws" };

// Synthetic 16x16 two-color JPEGs. IMAGE and SAME_SIZE_IMAGE are both 301 bytes.
const IMAGE = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAQABADASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAAAAQF/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABQBAQAAAAAAAAAAAAAAAAAAAAT/xAAZEQACAwEAAAAAAAAAAAAAAAAEEQATIRT/2gAMAwEAAhEDEQA/AK2QBggnO9bhCSb1iU//2Q==",
  "base64",
);
const SAME_SIZE_IMAGE = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAQABADASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAAAAID/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABUBAQEAAAAAAAAAAAAAAAAAAAME/8QAGhEAAgIDAAAAAAAAAAAAAAAAABEDBBITIf/aAAwDAQACEQMRAD8AtiA5JMyWzZ3riR//2Q==",
  "base64",
);
const OTHER_SIZE_IMAGE = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAQABADASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAAAAQF/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABQBAQAAAAAAAAAAAAAAAAAAAAT/xAAcEQACAQUBAAAAAAAAAAAAAAAEEQASExQhIkH/2gAMAwEAAhEDEQA/AKGcAxBF5aSjwgsWrpteT//Z",
  "base64",
);

const CHALLENGE = {
  steps: [
    { width: 1280, height: 720, frameRate: 15 },
    { width: 320, height: 240, frameRate: 30 },
    { width: 1920, height: 1080, frameRate: 30 },
    { width: 640, height: 480, frameRate: 15 },
  ],
};

const newKey = () => generateKeyPair("ES256");

async function newSession(publicKey) {
  const { kty, crv, x, y } = await exportJWK(publicKey);
  return {
    sessionId: randomUUID(),
    nonce: base64url.encode(randomBytes(32)),
    publicKey: { kty, crv, x, y },
    challenge: CHALLENGE,
  };
}

function acceptedStep(requested) {
  return {
    requested: { ...requested },
    outcome: "accepted",
    obtained: { ...requested },
    switchMs: 694.6,
    intervalMedianMs: requested.frameRate === 15 ? 66.7 : 33.3,
    intervalStdDevMs: 6.1,
  };
}

function contentFor(session, image = IMAGE) {
  return {
    v: 1,
    sessionId: session.sessionId,
    nonce: session.nonce,
    capture: {
      sha256: createHash("sha256").update(image).digest("hex"),
      bytes: image.length,
      mime: "image/jpeg",
    },
    response: { steps: session.challenge.steps.map(acceptedStep) },
    environment: {
      sdkVersion: "0.1.0",
      openMs: 533,
      maxWidth: 1920,
      maxHeight: 1080,
      maxFrameRate: 30,
      exposedControls: ["brightness", "exposureMode"],
    },
  };
}

function signText(text, key, header = HEADER) {
  return new CompactSign(new TextEncoder().encode(text)).setProtectedHeader(header).sign(key);
}

const sign = (content, key, header) => signText(JSON.stringify(content), key, header);

const { publicKey, privateKey } = await newKey();
const session = await newSession(publicKey);

/** Signs the default valid content after applying `change` to it. */
function signChanged(change) {
  const content = contentFor(session);
  change(content);
  return sign(content, privateKey);
}

const vectors = [];
function add(id, attack, expectedCode, description, envelope, image = IMAGE) {
  vectors.push({
    id,
    attack,
    description,
    session,
    envelope,
    imageBase64: image.toString("base64"),
    expectedCode,
  });
}

add("valid-all-accepted", null, null, "Four accepted steps.", await signChanged(() => {}));

add(
  "valid-refused-and-timeout",
  null,
  null,
  "One refused step and one timed out step; the camera kept its previous resolution.",
  await signChanged(({ response: { steps } }) => {
    Object.assign(steps[1], {
      outcome: "refused",
      obtained: { ...steps[0].obtained },
      switchMs: null,
    });
    Object.assign(steps[2], {
      outcome: "timeout",
      obtained: { ...steps[0].obtained },
      switchMs: null,
      intervalMedianMs: null,
      intervalStdDevMs: null,
    });
  }),
);

add(
  "valid-rotated",
  null,
  null,
  "Accepted steps with width and height swapped, as on a phone held upright.",
  await signChanged(({ response: { steps } }) => {
    for (const { obtained } of steps) {
      [obtained.width, obtained.height] = [obtained.height, obtained.width];
    }
  }),
);

add(
  "valid-all-nullable-null",
  null,
  null,
  "Every nullable field is null.",
  await signChanged(({ response: { steps }, environment }) => {
    for (const step of steps) {
      step.obtained.frameRate = null;
      Object.assign(step, { switchMs: null, intervalMedianMs: null, intervalStdDevMs: null });
    }
    Object.assign(environment, {
      openMs: null,
      maxWidth: null,
      maxHeight: null,
      maxFrameRate: null,
    });
  }),
);

{
  const otherKey = await newKey();
  const otherSession = await newSession(otherKey.publicKey);
  add(
    "a2-other-session-other-key",
    "A2",
    "SIGNATURE_INVALID",
    "Envelope from another session, signed with that session's key.",
    await sign(contentFor(otherSession), otherKey.privateKey),
  );

  add(
    "a2-same-key-other-nonce",
    "A2",
    "ENVELOPE_INVALID",
    "Signed with this session's key, but carries another session's nonce.",
    await signChanged((c) => (c.nonce = otherSession.nonce)),
  );

  add(
    "a2-same-key-other-session-id",
    "A2",
    "ENVELOPE_INVALID",
    "Signed with this session's key, but carries another session's ID.",
    await signChanged((c) => (c.sessionId = otherSession.sessionId)),
  );
}

add(
  "a3-image-swapped-same-size",
  "A3",
  "IMAGE_MISMATCH",
  "Image replaced after signing by another JPEG of the same size.",
  await signChanged(() => {}),
  SAME_SIZE_IMAGE,
);

add(
  "a3-image-swapped-other-size",
  "A3",
  "IMAGE_MISMATCH",
  "Image replaced after signing by a JPEG of a different size.",
  await signChanged(() => {}),
  OTHER_SIZE_IMAGE,
);

{
  const [header, , signature] = (await signChanged(() => {})).split(".");
  const tampered = contentFor(session);
  tampered.response.steps[0].switchMs = 100;
  add(
    "a4-content-tampered",
    "A4",
    "SIGNATURE_INVALID",
    "Content changed after signing; header and signature kept.",
    [header, base64url.encode(JSON.stringify(tampered)), signature].join("."),
  );
}

{
  const attacker = await newKey();
  const { kty, crv, x, y } = await exportJWK(attacker.publicKey);
  add(
    "a5-other-key-embedded-jwk",
    "A5",
    "SIGNATURE_INVALID",
    "Signed with an attacker key whose public part is embedded in the jwk header.",
    await sign(contentFor(session), attacker.privateKey, { ...HEADER, jwk: { kty, crv, x, y } }),
  );
}

add(
  "alg-none",
  null,
  "SIGNATURE_INVALID",
  "alg none with an empty signature.",
  // jose refuses to produce unsigned JWS, so this one is assembled by hand.
  [
    base64url.encode(JSON.stringify({ ...HEADER, alg: "none" })),
    base64url.encode(JSON.stringify(contentFor(session))),
    "",
  ].join("."),
);

add(
  "alg-hs256",
  null,
  "SIGNATURE_INVALID",
  "alg HS256 using the session's public JWK text as the HMAC secret.",
  await sign(contentFor(session), new TextEncoder().encode(JSON.stringify(session.publicKey)), {
    ...HEADER,
    alg: "HS256",
  }),
);

add(
  "typ-missing",
  null,
  "SIGNATURE_INVALID",
  "Correct signature, but no typ header.",
  await sign(contentFor(session), privateKey, { alg: "ES256" }),
);

add(
  "typ-jwt",
  null,
  "SIGNATURE_INVALID",
  "Correct signature, but typ is JWT.",
  await sign(contentFor(session), privateKey, { alg: "ES256", typ: "JWT" }),
);

add("not-a-jws", null, "SIGNATURE_INVALID", "Text that is not a JWS.", "this is not a JWS");

add(
  "a8-steps-reordered",
  "A8",
  "CHALLENGE_MISMATCH",
  "The drawn steps answered in another order.",
  await signChanged(({ response: { steps } }) => {
    [steps[0], steps[1]] = [steps[1], steps[0]];
  }),
);

add(
  "a8-other-frame-rate",
  "A8",
  "CHALLENGE_MISMATCH",
  "First step requests 30 fps where 15 was drawn.",
  await signChanged(({ response: { steps } }) => {
    steps[0].requested.frameRate = 30;
  }),
);

add(
  "a8-accepted-other-resolution",
  "A8",
  "CHALLENGE_MISMATCH",
  "A step marked accepted obtained a resolution other than the requested one.",
  await signChanged(({ response: { steps } }) => {
    Object.assign(steps[0].obtained, { width: 640, height: 480 });
  }),
);

{
  const notJpeg = Buffer.from("This is plain text, not a JPEG.");
  add(
    "a9-image-not-jpeg",
    "A9",
    "IMAGE_INVALID",
    "Size and hash match the signed values, but the file is not a JPEG.",
    await sign(contentFor(session, notJpeg), privateKey),
    notJpeg,
  );
}

add(
  "unknown-field",
  null,
  "ENVELOPE_INVALID",
  "Unknown field inside environment.",
  await signChanged((c) => (c.environment.cameraName = "Synthetic Camera")),
);

add(
  "missing-field",
  null,
  "ENVELOPE_INVALID",
  "openMs is absent. Zero is valid for it, so absence must not be read as zero.",
  await signChanged((c) => delete c.environment.openMs),
);

add(
  "trailing-data",
  null,
  "ENVELOPE_INVALID",
  "A second JSON value follows the content.",
  await signText(`${JSON.stringify(contentFor(session))}{}`, privateKey),
);

add(
  "duplicate-key",
  null,
  "ENVELOPE_INVALID",
  "openMs appears twice with the same valid value.",
  await signText(
    JSON.stringify(contentFor(session)).replace('"openMs":533', '"openMs":533,"openMs":533'),
    privateKey,
  ),
);

add("version-2", null, "ENVELOPE_INVALID", "v is 2.", await signChanged((c) => (c.v = 2)));

add(
  "three-steps",
  null,
  "ENVELOPE_INVALID",
  "Three steps instead of four.",
  await signChanged((c) => c.response.steps.pop()),
);

add(
  "refused-with-switch-ms",
  null,
  "ENVELOPE_INVALID",
  "switchMs is set on a refused step.",
  await signChanged(({ response: { steps } }) => {
    Object.assign(steps[1], { outcome: "refused", obtained: { ...steps[0].obtained } });
  }),
);

// Every run creates new keys, so passing ids rewrites only those vectors.
const ids = process.argv.slice(2);
const selected = ids.length === 0 ? vectors : vectors.filter(({ id }) => ids.includes(id));
for (const vector of selected) {
  await writeFile(new URL(`${vector.id}.json`, OUT_DIR), `${JSON.stringify(vector, null, 2)}\n`);
}
console.log(`${selected.length} vectors written`);
