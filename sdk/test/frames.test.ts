import { describe, expect, it } from "vitest";
import { computeRhythm, type Frame, sameResolution } from "../src/frames";

function frame(presentedFrames: number, at: number, captureTime?: number): Frame {
  return { presentedFrames, at, captureTime };
}

describe("computeRhythm", () => {
  it("returns the median and standard deviation of the intervals", () => {
    const frames = [frame(1, 0), frame(2, 30), frame(3, 70), frame(4, 100), frame(5, 140)];
    expect(computeRhythm(frames)).toEqual({ medianMs: 35, stdDevMs: 5 });
  });

  it("uses the middle interval when their number is odd", () => {
    const frames = [frame(1, 0), frame(2, 10), frame(3, 110), frame(4, 130)];
    expect(computeRhythm(frames)?.medianMs).toBe(20);
  });

  it("ignores intervals across missed frames", () => {
    const frames = [frame(1, 0), frame(2, 33), frame(5, 132), frame(6, 165), frame(7, 198)];
    expect(computeRhythm(frames)).toEqual({ medianMs: 33, stdDevMs: 0 });
  });

  it("prefers captureTime when every frame has it", () => {
    const frames = [frame(1, 0, 100), frame(2, 90, 150), frame(3, 95, 200)];
    expect(computeRhythm(frames)).toEqual({ medianMs: 50, stdDevMs: 0 });
  });

  it("uses the callback time when any frame lacks captureTime", () => {
    const frames = [frame(1, 0, 100), frame(2, 40), frame(3, 80, 200)];
    expect(computeRhythm(frames)).toEqual({ medianMs: 40, stdDevMs: 0 });
  });

  it("returns null with fewer than two usable intervals", () => {
    expect(computeRhythm([])).toBeNull();
    expect(computeRhythm([frame(1, 0)])).toBeNull();
    expect(computeRhythm([frame(1, 0), frame(2, 33)])).toBeNull();
    expect(computeRhythm([frame(1, 0), frame(3, 66), frame(5, 132), frame(6, 165)])).toBeNull();
  });
});

describe("sameResolution", () => {
  const requested = { width: 1280, height: 720 };

  it.each([
    ["equal", { width: 1280, height: 720 }, true],
    ["rotated", { width: 720, height: 1280 }, true],
    ["another width", { width: 960, height: 720 }, false],
    ["another height", { width: 1280, height: 960 }, false],
    ["square", { width: 720, height: 720 }, false],
  ])("%s", (_name, size, expected) => {
    expect(sameResolution(size, requested)).toBe(expected);
  });
});
