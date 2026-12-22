# LACRE

**Linked Authentication of Capture, Response and Envelope**

[![CI](https://github.com/thiagonatandev/lacre/actions/workflows/ci.yml/badge.svg)](https://github.com/thiagonatandev/lacre/actions/workflows/ci.yml)

"Lacre" is the Portuguese word for "seal".

LACRE checks that a photo, the camera's response to a challenge and the upload belong to the same session and arrived unchanged.

It does not prove that the photo came from a real camera or a real person. Anyone who controls the browser can still forge a valid capture, and the [attack lab](docs/lab.md) shows how.

![LACRE demo in Portuguese after a capture. A yellow panel reads "Envio íntegro" and, below it, a dashed panel reads "Origem não verificada".](docs/demo.png)

*The demo after a capture with Chromium's simulated camera. "Envio íntegro" means "upload intact". "Origem não verificada" means "origin not verified", and every result says so.*

## What the attack lab shows

One command runs the documented attacks against the real server, over HTTP and through a browser. In the [latest report](docs/lab.md), 9 attacks are blocked, 3 pass and 1 was not run.

| ID | Attack | Result |
|---|---|---|
| A1 | Send the same envelope again | Blocked |
| A2 | Use an envelope in another session | Blocked |
| A3 | Replace the image after signing | Blocked |
| A4 | Change the camera response after signing | Blocked |
| A5 | Use someone else's session ID with another key | Blocked, and the owner can still send |
| A6 | Send after the deadline | Blocked |
| A7 | Send 50 copies at the same time | Exactly 1 accepted, 49 blocked |
| A8 | Sign a response to a different challenge | Blocked |
| A9 | Send an oversized file, a file that is not a JPEG or a malformed request | Blocked |
| A10 | Use a virtual camera (simulated in Chromium) | **Passes** |
| A11 | Replace `getUserMedia` in the page | **Passes** |
| A12 | Use a USB capture card | Not run: it needs hardware |
| A13 | Forge the whole client with a script | **Passes** |

"Passes" means that the server accepted the attack. These are known failures. The lab itself fails if any result differs from the expected one.

## Why three attacks pass

- **A10, virtual camera:** The browser delivers frames from a virtual camera the same way it delivers frames from a physical one. Detecting it would take proof of origin from the camera hardware, which the browser does not offer to a page.
- **A11, replaced `getUserMedia`:** The SDK runs in a page that the attacker controls, so any check in that page can be replaced too. Detecting it would take a guarantee, from outside the page, that the browser and the code were not modified.
- **A13, forged client:** The server only sees HTTP requests, and a script can send the same ones as the SDK. Detecting it would take attestation that the key was created by an unmodified app on an unmodified device.

## How it works

```mermaid
sequenceDiagram
    participant S as SDK (browser)
    participant B as Server (Go)
    S->>B: Public key
    B-->>S: Session ID, nonce, challenge
    S->>S: Run the challenge, take the photo, sign
    S->>B: Signed envelope and JPEG
    B-->>S: Integrity result, origin "unverified"
```

1. The person allows the camera, and the SDK creates a P-256 key pair whose private key cannot be exported.
2. The server opens a session that lasts 120 seconds. It sends a nonce and a challenge: four resolutions in random order, each at 15 or 30 fps.
3. The SDK asks the camera for each resolution, records how it reacts and takes a photo.
4. The SDK signs an envelope with the session ID, the nonce, the image hash and the measurements. The envelope is a compact JWS signed with ES256.
5. The server checks the signature and the deadline, consumes the session, and then checks the content, the image and the challenge.

Two decisions matter most:

- **A session is consumed only after a valid signature.** Someone who learns a session ID cannot use it up, because they do not have the key. After a valid signature there is a single attempt, even if a later check fails.
- **Go validates what JavaScript signs.** The two sides share no code. They share [test vectors](testvectors), so a misreading of the protocol on one side is not repeated on the other.

## Camera measurements

The challenge only collects data. A camera that refuses a resolution is not rejected. The server only checks that the response answers the challenge it sent.

I took these measurements with the SDK:

| Measurement | Android phone, Samsung Internet 31 | OBS through the Iriun virtual device, Chrome 145 on Linux |
|---|---|---|
| Captures | 2 | 1 |
| Resolutions accepted | 8 of 8 | 1 of 4 |
| Time to switch resolution | 580.1 to 838.6 ms | 11.3 ms |
| Time to open the camera | 577.2 ms, measured in one capture | 28.8 ms |
| Controls exposed | 9 | 0 |

This is 3 captures, from one phone and one virtual driver. It does not prove that virtual cameras can be detected, and a forged client can invent every one of these values. It only justifies collecting more data.

## Privacy

- The image stays in memory while the server checks it. It is never written to the database or the logs.
- Measurements are stored only if the person opts in, and the option starts unchecked. They have no link to the session and are deleted after 180 days.
- Whoever opts in receives a code to delete their measurement earlier. The server stores only a hash of the code, so a lost code cannot be recovered. If the response is lost on the way, the person never sees the code, and the measurement stays until the 180 days are over.

## Run it locally

You need:

- Go 1.21 or newer. It downloads the pinned version, 1.26.12, by itself.
- Node.js 24.22.1, the version used in CI.
- Docker with Compose. I used Compose 2.39.4.

Clone the repository, start PostgreSQL 18 and apply the migrations to the development and test databases:

```sh
git clone https://github.com/thiagonatandev/lacre.git
cd lacre
docker compose up -d --wait
for db in lacre lacre_test; do
  for file in server/migrations/*.sql; do
    docker compose exec -T postgres psql -U lacre -d "$db" -v ON_ERROR_STOP=1 -1 < "$file"
  done
done
```

Build the demo:

```sh
npm ci --prefix sdk
npm ci --prefix demo
npm run build --prefix demo
```

Start the server, open <http://127.0.0.1:8080> and stop it with Ctrl+C:

```sh
(cd server && DATABASE_URL=postgres://lacre:lacre@127.0.0.1:5433/lacre STATIC_DIR=../demo/dist go run ./cmd/lacre)
```

If port 8080 is taken, set `ADDR`, for example `ADDR=127.0.0.1:8090`.

Run the tests. The browser tests need Chromium. On Linux, add `--with-deps` to the install command if system libraries are missing:

```sh
export TEST_DATABASE_URL=postgres://lacre:lacre@127.0.0.1:5433/lacre_test
(cd sdk && npx playwright install --no-shell chromium)
(cd server && go test -count=1 ./...)
npm test --prefix sdk
npm run test:e2e --prefix sdk
npm run test:e2e --prefix demo
```

Run the attack lab in the same terminal. It takes about 2 minutes, because A6 really waits for a session to expire. It rewrites `docs/lab.md`.

```sh
npm ci --prefix lab
npm run lab --prefix lab
```

## Repository

```text
server/       Go server: validation, API and migrations
sdk/          TypeScript SDK: camera, challenge, capture and signature
demo/         page that uses the SDK
testvectors/  signed cases read by both Go and TypeScript
lab/          attacks A1 to A13
docs/         protocol, threat model and lab report
```

## Known limits and next steps

- There is no rate limiting, so this is not ready for public exposure.
- The measurements come from very few devices. I want more of them before drawing any conclusion.
- The automated browser tests run only in Chromium.
- An Android app with hardware attestation is an idea for the future. It is out of scope for v1.

## Documentation

These documents and the demo are in Portuguese:

- [Threat model and protocol](docs/v1.md)
- [Attack lab report](docs/lab.md)

## License

Copyright 2026 Thiago Natan da Silva, licensed under [Apache-2.0](LICENSE).
