import { expect, it } from "vitest";
import { controlNames, dimensionOrNull, frameRateOrNull, millisOrNull } from "../src/limits";

it.each([
  [1, 1],
  [7680, 7680],
  [0, null],
  [7681, null],
  [640.5, null],
  [Number.NaN, null],
  [undefined, null],
])("dimension %s becomes %s", (value, expected) => {
  expect(dimensionOrNull(value)).toBe(expected);
});

it.each([
  [0.5, 0.5],
  [240, 240],
  [0, null],
  [240.1, null],
  [Number.NaN, null],
  [undefined, null],
])("frame rate %s becomes %s", (value, expected) => {
  expect(frameRateOrNull(value)).toBe(expected);
});

it.each([
  [0, 0],
  [694.6123, 694.6],
  [120_000, 120_000],
  [-1, null],
  [120_000.1, null],
  [Number.POSITIVE_INFINITY, null],
  [Number.NaN, null],
  [undefined, null],
])("duration %s becomes %s", (value, expected) => {
  expect(millisOrNull(value)).toBe(expected);
});

it("keeps only the names of camera controls", () => {
  const capabilities = {
    deviceId: "secret",
    groupId: "secret",
    width: { max: 1920 },
    height: { max: 1080 },
    aspectRatio: {},
    frameRate: { max: 30 },
    facingMode: [],
    resizeMode: ["none"],
    brightness: { min: 0, max: 255 },
    exposureMode: ["manual"],
    "not-a-name": 1,
    ["a".repeat(65)]: 1,
  };
  expect(controlNames(capabilities)).toEqual(["brightness", "exposureMode"]);
});

it("sends at most 32 controls", () => {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const names = Array.from({ length: 40 }, (_, i) => `x${letters[i % 26]}${letters[i >> 4]}`);
  const capabilities = Object.fromEntries(names.map((name) => [name, 1]));
  expect(Object.keys(capabilities)).toHaveLength(40);
  expect(controlNames(capabilities)).toHaveLength(32);
});
