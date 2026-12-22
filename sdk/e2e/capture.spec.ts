import { expect, type Page, test } from "@playwright/test";
import type { Content, Session } from "../src/envelope";

const VALID = { value: { integrity: "valid", origin: "unverified", reasons: [] } };
const refused = (reason: string) => ({
  value: { integrity: "invalid", origin: "unverified", reasons: [reason] },
});

async function load(page: Page, url = "/") {
  await page.goto(url);
  await page.waitForFunction(() => "lacre" in window);
}

const open = (page: Page) => page.evaluate(() => window.lacre.open());
const capture = (page: Page) => page.evaluate(() => window.lacre.capture());

async function loadAndOpen(page: Page) {
  await load(page);
  expect(await open(page)).toEqual({ value: null });
}

function reached(page: Page, stage: string) {
  return page.waitForFunction(
    (stage) => window.lacre.progress.some((progress) => progress.stage === stage),
    stage,
  );
}

/** Headless Chromium never hides a page, so the change is simulated. */
function hide(page: Page) {
  return page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

/** Contents of the envelopes sent so far. */
function sentContents(page: Page): Promise<Content[]> {
  return page.evaluate(() =>
    window.lacre.sent.map(({ envelope }) => {
      const payload = envelope.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
      return JSON.parse(atob(payload)) as Content;
    }),
  );
}

/** Replaces applyConstraints() for the 1920x1080 step only. */
function replaceLargestStep(page: Page, how: "refuse" | "hang" | "answer late" | "fail") {
  return page.evaluate((how) => {
    const track = window.lacre.track!;
    const original = track.applyConstraints.bind(track);
    track.applyConstraints = async (constraints) => {
      const width = constraints?.width;
      if (typeof width !== "object" || width.exact !== 1920) return original(constraints);
      switch (how) {
        case "refuse":
          // No camera has this width, so the browser itself refuses it.
          return original({ ...constraints, width: { exact: 100_000 } });
        case "hang":
          return new Promise(() => {});
        case "answer late":
          await new Promise((resolve) => setTimeout(resolve, 5500));
          return original(constraints);
        case "fail":
          throw new DOMException("message", "NotReadableError");
      }
    };
  }, how);
}

test("a full capture is valid", async ({ page }, testInfo) => {
  await loadAndOpen(page);
  expect(await capture(page)).toEqual(VALID);

  const [content] = await sentContents(page);
  await testInfo.attach("envelope", {
    body: JSON.stringify(content, null, 2),
    contentType: "application/json",
  });
  expect(content!.response.steps).toHaveLength(4);
  for (const [i, step] of content!.response.steps.entries()) {
    expect(step.outcome).toBe("accepted");
    expect(step.obtained).toMatchObject({
      width: step.requested.width,
      height: step.requested.height,
    });
    // The preview is already 1280x720, so that step changes nothing if it is first.
    if (i === 0 && step.requested.width === 1280) expect(step.switchMs).toBeNull();
    else expect(step.switchMs).toBeGreaterThan(0);
    expect(step.intervalMedianMs).toBeGreaterThan(0);
    expect(step.intervalStdDevMs).not.toBeNull();
  }

  const device = await page.evaluate(() => {
    const { deviceId, groupId } = window.lacre.track!.getSettings();
    return [deviceId!, groupId!, window.lacre.track!.label];
  });
  for (const identifier of device) {
    expect(identifier).not.toBe("");
    expect(JSON.stringify(content)).not.toContain(identifier);
  }

  expect(await page.evaluate(() => window.lacre.progress)).toEqual([
    { stage: "session" },
    ...[1, 2, 3, 4].map((step) => ({ stage: "challenge", step, steps: 4 })),
    { stage: "photo" },
    { stage: "upload" },
  ]);
});

test("each capture uses a new session and a new key", async ({ page }) => {
  await loadAndOpen(page);
  expect(await capture(page)).toEqual(VALID);
  expect(await capture(page)).toEqual(VALID);

  const [first, second] = await sentContents(page);
  expect(first!.nonce).not.toBe(second!.nonce);
  expect(first!.sessionId).not.toBe(second!.sessionId);
  const publicKeys = await page.evaluate(() =>
    Promise.all(
      window.lacre.keys.map(async ({ publicKey }) => {
        return (await crypto.subtle.exportKey("jwk", publicKey)).x;
      }),
    ),
  );
  expect(publicKeys).toHaveLength(2);
  expect(publicKeys[0]).not.toBe(publicKeys[1]);
});

test("the private key cannot be exported and nothing is stored", async ({ page, context }) => {
  await loadAndOpen(page);
  expect(await capture(page)).toEqual(VALID);

  const attempts = await page.evaluate(async () => {
    const { privateKey } = window.lacre.keys[0]!;
    const errors: string[] = [];
    for (const format of ["jwk", "pkcs8"] as const) {
      await crypto.subtle.exportKey(format, privateKey).then(
        () => errors.push("exported"),
        (error: Error) => errors.push(error.name),
      );
    }
    return { extractable: privateKey.extractable, errors };
  });
  expect(attempts).toEqual({
    extractable: false,
    errors: ["InvalidAccessError", "InvalidAccessError"],
  });

  const stored = await page.evaluate(async () => ({
    local: localStorage.length,
    session: sessionStorage.length,
    databases: (await indexedDB.databases()).length,
  }));
  expect(stored).toEqual({ local: 0, session: 0, databases: 0 });
  expect(await context.cookies()).toEqual([]);
});

test("an image replaced on the way is refused", async ({ page }) => {
  await loadAndOpen(page);
  await page.evaluate(() => {
    window.lacre.tamper = async (form) => {
      const canvas = new OffscreenCanvas(1280, 720);
      canvas.getContext("2d")!.fillRect(0, 0, 1280, 720);
      form.set("image", await canvas.convertToBlob({ type: "image/jpeg" }));
    };
  });
  expect(await capture(page)).toEqual(refused("IMAGE_MISMATCH"));
});

test("an envelope changed on the way is refused", async ({ page }) => {
  await loadAndOpen(page);
  await page.evaluate(() => {
    window.lacre.tamper = (form) => {
      const [header, payload, signature] = (form.get("envelope") as string).split(".");
      const text = atob(payload!.replace(/-/g, "+").replace(/_/g, "/"));
      const changed = btoa(text.replace('"openMs":', '"openMs":1'))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=/g, "");
      form.set("envelope", [header, changed, signature].join("."));
    };
  });
  expect(await capture(page)).toEqual(refused("SIGNATURE_INVALID"));
});

test("a resolution the camera refuses is reported and the capture goes on", async ({ page }) => {
  await loadAndOpen(page);
  await replaceLargestStep(page, "refuse");
  expect(await capture(page)).toEqual(VALID);

  const [content] = await sentContents(page);
  for (const step of content!.response.steps) {
    if (step.requested.width === 1920) {
      expect(step).toMatchObject({ outcome: "refused", switchMs: null });
      expect(step.obtained.width).not.toBe(1920);
      expect(step.intervalMedianMs).toBeGreaterThan(0);
    } else {
      expect(step.outcome).toBe("accepted");
    }
  }
});

test("an answer after 5 s is a timeout and does not disturb the next steps", async ({ page }) => {
  await loadAndOpen(page);
  await replaceLargestStep(page, "answer late");
  expect(await capture(page)).toEqual(VALID);

  const [content] = await sentContents(page);
  for (const { requested, outcome, switchMs } of content!.response.steps) {
    if (requested.width === 1920) expect({ outcome, switchMs }).toEqual({ outcome: "timeout", switchMs: null });
    else expect(outcome).toBe("accepted");
  }
});

test("a camera that never answers interrupts the capture", async ({ page }) => {
  await loadAndOpen(page);
  await replaceLargestStep(page, "hang");
  expect(await capture(page)).toEqual({ code: "CAMERA_UNAVAILABLE" });
  expect(await sentContents(page)).toEqual([]);
});

test("any other camera error interrupts the capture", async ({ page }) => {
  await loadAndOpen(page);
  await replaceLargestStep(page, "fail");
  expect(await capture(page)).toEqual({ code: "CAMERA_UNAVAILABLE" });
});

for (const permission of ["granted", "prompt", "unsupported"]) {
  test(`openMs with the permission ${permission} before opening`, async ({ page }) => {
    await page.addInitScript((permission) => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        await new Promise((resolve) => setTimeout(resolve, 500));
        return original(constraints);
      };
      // The real state is "granted" here, or the camera could not open unattended.
      if (permission === "prompt") {
        navigator.permissions.query = async () => ({ state: "prompt" }) as PermissionStatus;
      } else if (permission === "unsupported") {
        navigator.permissions.query = () => Promise.reject(new TypeError("unsupported"));
      }
    }, permission);
    await loadAndOpen(page);
    expect(await capture(page)).toEqual(VALID);
    const [content] = await sentContents(page);
    if (permission === "granted") {
      expect(content!.environment.openMs).toBeGreaterThanOrEqual(500);
      expect(content!.environment.openMs).toBeLessThan(10_000);
    } else {
      expect(content!.environment.openMs).toBeNull();
    }
  });
}

test("a chosen camera is opened and its ID is never sent", async ({ page }) => {
  const bodies: string[] = [];
  page.on("request", (request) => bodies.push(request.url() + (request.postData() ?? "")));
  await loadAndOpen(page);
  const deviceId = await page.evaluate(() => {
    const { deviceId } = window.lacre.track!.getSettings();
    window.lacre.close();
    return deviceId!;
  });
  expect(await page.evaluate((deviceId) => window.lacre.open({ deviceId }), deviceId)).toEqual({ value: null });
  expect(await page.evaluate(() => window.lacre.track!.getSettings().deviceId)).toBe(deviceId);
  expect(await capture(page)).toEqual(VALID);
  const [sent] = await page.evaluate(() => window.lacre.sent);
  expect(sent!.fields).toEqual(["envelope", "image"]);
  expect(JSON.stringify(await sentContents(page))).not.toContain(deviceId);
  expect(bodies.join()).not.toContain(deviceId);
});

test("a camera that does not exist is CAMERA_UNAVAILABLE", async ({ page }) => {
  await load(page);
  expect(await page.evaluate(() => window.lacre.open({ deviceId: "missing" }))).toEqual({
    code: "CAMERA_UNAVAILABLE",
  });
});

test("a denied permission is CAMERA_DENIED", async ({ page, context }) => {
  await context.clearPermissions();
  await load(page);
  expect(await open(page)).toEqual({ code: "CAMERA_DENIED" });
});

test("a page without HTTPS is INSECURE_CONTEXT", async ({ page }) => {
  await load(page, "http://insecure.test:18082/");
  expect(await open(page)).toEqual({ code: "INSECURE_CONTEXT" });
});

test("hiding the page during the challenge is PAGE_HIDDEN", async ({ page }) => {
  await loadAndOpen(page);
  const result = capture(page);
  await reached(page, "challenge");
  await hide(page);
  expect(await result).toEqual({ code: "PAGE_HIDDEN" });
});

test("hiding the page during the upload keeps the result", async ({ page }) => {
  await loadAndOpen(page);
  await page.route("**/capture", async (route) => {
    await hide(page);
    await route.continue();
  });
  expect(await capture(page)).toEqual(VALID);
});

test("losing the camera during the challenge is CAMERA_LOST", async ({ page, context }) => {
  await loadAndOpen(page);
  const result = capture(page);
  await reached(page, "challenge");
  // Chromium ends the track when the permission is revoked.
  await context.clearPermissions();
  expect(await result).toEqual({ code: "CAMERA_LOST" });
  expect(await capture(page)).toEqual({ code: "CAMERA_LOST" });
});

test("a second simultaneous capture is BUSY and the first one finishes", async ({ page }) => {
  await loadAndOpen(page);
  const results = await page.evaluate(() =>
    Promise.all([window.lacre.capture(), window.lacre.capture()]),
  );
  expect(results).toEqual([VALID, { code: "BUSY" }]);
});

for (const path of ["sessions", "capture"]) {
  test(`a network failure on ${path} is NETWORK_ERROR, without a retry`, async ({ page }) => {
    let attempts = 0;
    await page.route(`**/${path}`, (route) => {
      attempts++;
      return route.abort("connectionreset");
    });
    await loadAndOpen(page);
    expect(await capture(page)).toEqual({ code: "NETWORK_ERROR" });
    expect(attempts).toBe(1);
  });

  test(`a server failure on ${path} is SERVER_ERROR`, async ({ page }) => {
    await page.route(`**/${path}`, (route) =>
      route.fulfill({
        status: 500,
        json: { integrity: "invalid", origin: "unverified", reasons: ["INTERNAL"] },
      }),
    );
    await loadAndOpen(page);
    expect(await capture(page)).toEqual({ code: "SERVER_ERROR" });
  });
}

test("the photo does not keep the resolution of a last 320x240 step", async ({ page }) => {
  // Asks the real server for sessions until the draw ends in 320x240.
  await page.route("**/v1/sessions", async (route) => {
    for (;;) {
      const response = await route.fetch();
      const session = (await response.json()) as Session;
      if (session.challenge.steps.at(-1)!.width === 320) return route.fulfill({ response });
    }
  });
  await loadAndOpen(page);
  expect(await capture(page)).toEqual(VALID);
  const [content] = await sentContents(page);
  expect(content!.response.steps.at(-1)).toMatchObject({
    outcome: "accepted",
    obtained: { width: 320, height: 240 },
  });
  const [photo] = await page.evaluate(() => window.lacre.sent);
  expect(photo).toMatchObject({ width: 1280, height: 720 });
});

test("without requestVideoFrameCallback there is no timing, but the capture is valid", async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(HTMLVideoElement.prototype, "requestVideoFrameCallback");
  });
  await loadAndOpen(page);
  expect(await capture(page)).toEqual(VALID);
  const [content] = await sentContents(page);
  for (const step of content!.response.steps) {
    expect(step).toMatchObject({
      outcome: "accepted",
      switchMs: null,
      intervalMedianMs: null,
      intervalStdDevMs: null,
    });
  }
});

test("close() releases the camera and can be repeated", async ({ page }) => {
  await loadAndOpen(page);
  expect(await page.evaluate(() => window.lacre.track!.readyState)).toBe("live");
  const state = await page.evaluate(() => {
    window.lacre.close();
    window.lacre.close();
    return { track: window.lacre.track!.readyState, cleared: window.lacre.video.srcObject === null };
  });
  expect(state).toEqual({ track: "ended", cleared: true });
  expect(await capture(page)).toEqual({ code: "CAMERA_LOST" });
});

test("close() during a capture is CAMERA_LOST", async ({ page }) => {
  await loadAndOpen(page);
  const result = capture(page);
  await reached(page, "challenge");
  await page.evaluate(() => window.lacre.close());
  expect(await result).toEqual({ code: "CAMERA_LOST" });
  expect(await page.evaluate(() => window.lacre.track!.readyState)).toBe("ended");
});

for (const ending of ["success", "error"]) {
  test(`no listener or frame callback is left after ${ending}`, async ({ page }) => {
    await loadAndOpen(page);
    await page.evaluate(() => {
      const { track, video } = window.lacre;
      const active = new Set<string>();
      Object.assign(window, { active });
      for (const [name, target] of [["document", document], ["track", track!]] as const) {
        const add = target.addEventListener.bind(target);
        const remove = target.removeEventListener.bind(target);
        target.addEventListener = (type: string, ...rest: [EventListener]) => {
          active.add(`${name} ${type}`);
          add(type, ...rest);
        };
        target.removeEventListener = (type: string, ...rest: [EventListener]) => {
          active.delete(`${name} ${type}`);
          remove(type, ...rest);
        };
      }
      const request = video.requestVideoFrameCallback.bind(video);
      const cancel = video.cancelVideoFrameCallback.bind(video);
      video.requestVideoFrameCallback = (callback) => {
        const handle = request((...args) => {
          active.delete(`frame ${handle}`);
          callback(...args);
        });
        active.add(`frame ${handle}`);
        return handle;
      };
      video.cancelVideoFrameCallback = (handle) => {
        active.delete(`frame ${handle}`);
        cancel(handle);
      };
    });
    const activeNow = () =>
      page.evaluate(() => [...(window as unknown as { active: Set<string> }).active]);

    const result = capture(page);
    await reached(page, "challenge");
    expect(await activeNow()).toEqual(
      expect.arrayContaining(["document visibilitychange", "track ended"]),
    );
    if (ending === "error") await hide(page);
    expect(await result).toEqual(ending === "error" ? { code: "PAGE_HIDDEN" } : VALID);
    expect(await activeNow()).toEqual([]);
  });
}
