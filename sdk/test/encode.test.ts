import { expect, it } from "vitest";
import { encodeJpeg } from "../src/photo";

const LIMIT = 2 * 1024 * 1024;

/** Canvas whose JPEG size depends on the quality. */
function canvasWith(sizeFor: (quality: number) => number) {
  const qualities: number[] = [];
  const canvas = {
    toBlob(callback: BlobCallback, type: string, quality: number) {
      qualities.push(quality);
      callback(new Blob([new Uint8Array(sizeFor(quality))], { type }));
    },
  } as HTMLCanvasElement;
  return { canvas, qualities };
}

it("keeps the first quality when the photo fits, even at the exact limit", async () => {
  const { canvas, qualities } = canvasWith(() => LIMIT);
  expect(await encodeJpeg(canvas)).toMatchObject({ size: LIMIT, type: "image/jpeg" });
  expect(qualities).toEqual([0.92]);
});

it("lowers the quality until the photo fits", async () => {
  const { canvas, qualities } = canvasWith((quality) => (quality > 0.7 ? LIMIT + 1 : 1000));
  expect((await encodeJpeg(canvas)).size).toBe(1000);
  expect(qualities).toEqual([0.92, 0.8, 0.6]);
});

it("fails when no quality fits", async () => {
  const { canvas } = canvasWith(() => LIMIT + 1);
  await expect(encodeJpeg(canvas)).rejects.toMatchObject({ code: "CAMERA_UNAVAILABLE" });
});
