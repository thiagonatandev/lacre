import { writeFileSync } from "node:fs";
import { chromium, type Page } from "@playwright/test";
// Only types: the page loads the built SDK from the server.
import type * as Sdk from "../../sdk/dist/index.d.ts";
import { describeAnswer, type Resolution } from "./client.ts";
import { ORIGIN } from "./server.ts";

/** What the SDK measured. It is reported as is, never judged. */
export interface Observation {
  accepted: Resolution[];
  steps: number;
  /** One per accepted step; null if the camera already was in that resolution. */
  switchMs: (number | null)[];
  controls: number;
}

const FAKE_CAMERA = "--use-fake-device-for-media-stream";

async function captureWithSdk(
  args: string[],
  prepare: (page: Page) => Promise<unknown> = async () => {},
): Promise<{ answer: string; observation: Observation; version: string }> {
  // The default headless shell has no camera permission support.
  const browser = await chromium.launch({ channel: "chromium", args });
  try {
    const context = await browser.newContext({ permissions: args.length > 0 ? ["camera"] : [] });
    const page = await context.newPage();
    await prepare(page);
    await page.goto(ORIGIN);
    const [response, { steps, environment }] = await Promise.all([
      page.waitForResponse(/\/capture$/),
      page.evaluate(async (sdkUrl) => {
        const { openCamera } = (await import(sdkUrl)) as typeof Sdk;
        const camera = await openCamera(document.querySelector("video")!);
        let measured: Sdk.Measurements;
        try {
          await camera.capture({ onMeasurements: (measurements) => (measured = measurements) });
        } finally {
          camera.close();
        }
        return measured!;
      }, "/lacre.js"),
    ]);
    const accepted = steps.filter((step) => step.outcome === "accepted");
    return {
      answer: describeAnswer(response.status(), await response.json()),
      observation: {
        accepted: accepted.map((step) => step.requested),
        steps: steps.length,
        switchMs: accepted.map((step) => step.switchMs),
        controls: environment.exposedControls.length,
      },
      version: browser.version(),
    };
  } finally {
    await browser.close();
  }
}

/** The SDK as it is, with the test camera of Chromium. */
export const captureNormally = () => captureWithSdk([FAKE_CAMERA]);

/** Chromium plays a 1920x1080 video as a camera that has no other resolution. */
export async function captureFromVideoFile(workDir: string) {
  const width = 1920;
  const height = 1080;
  const luma = width * height;
  const parts: BlobPart[] = [`YUV4MPEG2 W${width} H${height} F30:1 Ip A1:1 C420\n`];
  // Grey frames of increasing brightness, played in a loop.
  for (const brightness of [60, 100, 140, 180]) {
    parts.push("FRAME\n", new Uint8Array(luma).fill(brightness), new Uint8Array(luma / 2).fill(128));
  }
  const file = `${workDir}/camera.y4m`;
  writeFileSync(file, new Uint8Array(await new Blob(parts).arrayBuffer()));
  return captureWithSdk([FAKE_CAMERA, `--use-file-for-fake-video-capture=${file}`]);
}

/** The page gets a drawing instead of a camera. No camera or permission is used. */
export function captureFromCanvas() {
  return captureWithSdk([], (page) =>
    page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 1280;
        canvas.height = 720;
        const context = canvas.getContext("2d")!;
        let frame = 0;
        setInterval(() => {
          context.fillStyle = `hsl(${frame++ % 360} 50% 50%)`;
          context.fillRect(0, 0, canvas.width, canvas.height);
        }, 1000 / 30);
        return canvas.captureStream(30);
      };
    }),
  );
}
