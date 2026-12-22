import { expect, it } from "vitest";
import { photoSize } from "../src/photo";

it.each([
  ["16:9", [1920, 1080], [1280, 720]],
  ["16:9 at the limit", [1280, 720], [1280, 720]],
  ["4:3", [1600, 1200], [960, 720]],
  ["vertical 9:16", [1080, 1920], [720, 1280]],
  ["vertical 3:4", [1200, 1600], [720, 960]],
  ["very wide", [2560, 720], [1280, 360]],
  ["small", [320, 240], [320, 240]],
  ["small vertical", [240, 320], [240, 320]],
] as const)("%s", (_name, [width, height], [expectedWidth, expectedHeight]) => {
  expect(photoSize({ width, height })).toEqual({ width: expectedWidth, height: expectedHeight });
});
