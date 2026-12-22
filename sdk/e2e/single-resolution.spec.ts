import { expect, test as base } from "@playwright/test";
import type { Content } from "../src/envelope";

// Declared by hand because @types/node is not a dependency.
interface Fs {
  mkdtempSync(prefix: string): string;
  writeFileSync(path: string, data: Uint8Array): void;
  rmSync(path: string, options: { recursive: boolean }): void;
}
declare const process: {
  getBuiltinModule(id: "node:fs"): Fs;
  getBuiltinModule(id: "node:os"): { tmpdir(): string };
};
const fs = process.getBuiltinModule("node:fs");
const os = process.getBuiltinModule("node:os");

const WIDTH = 1920;
const HEIGHT = 1080;

/** A few grey frames of increasing brightness, which Chromium plays in a loop. */
function makeVideo(): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const parts = [encoder.encode(`YUV4MPEG2 W${WIDTH} H${HEIGHT} F30:1 Ip A1:1 C420\n`)];
  for (const brightness of [60, 100, 140, 180]) {
    const luma = WIDTH * HEIGHT;
    const frame = new Uint8Array(luma * 1.5).fill(128);
    frame.fill(brightness, 0, luma);
    parts.push(encoder.encode("FRAME\n"), frame);
  }
  const video = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    video.set(part, offset);
    offset += part.length;
  }
  return video;
}

// The browser needs the file as it starts, hence a worker fixture.
const test = base.extend<object, { launchOptions: { args: string[] } }>({
  launchOptions: [
    async ({}, use) => {
      const dir = fs.mkdtempSync(`${os.tmpdir()}/lacre-`);
      const file = `${dir}/camera.y4m`;
      fs.writeFileSync(file, makeVideo());
      await use({
        args: ["--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${file}`],
      });
      fs.rmSync(dir, { recursive: true });
    },
    { scope: "worker" },
  ],
});

// Chromium then scales the preview and the photo itself, and frame callbacks go
// on reporting the original size. OBS Virtual Camera behaves like this.
test("a camera with a single resolution completes the capture", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "lacre" in window);
  expect(await page.evaluate(() => window.lacre.open())).toEqual({ value: null });
  expect(await page.evaluate(() => window.lacre.capture())).toEqual({
    value: { integrity: "valid", origin: "unverified", reasons: [] },
  });

  const [sent] = await page.evaluate(() => window.lacre.sent);
  expect(sent).toMatchObject({ width: 1280, height: 720 });
  const payload = sent!.envelope.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
  const { response } = JSON.parse(atob(payload)) as Content;
  expect(response.steps).toHaveLength(4);
  for (const { requested, outcome } of response.steps) {
    expect(outcome, `${requested.width}x${requested.height}`).toBe(
      requested.width === WIDTH ? "accepted" : "refused",
    );
  }
});
