// Limits of section 3.5 of docs/v1.md. Values outside them become null.

const MAX_CONTROLS = 32;

// Reported by getCapabilities() for any camera, so they are not controls. The
// IDs would also identify the device.
const NOT_CONTROLS = new Set([
  "width",
  "height",
  "aspectRatio",
  "frameRate",
  "facingMode",
  "resizeMode",
  "deviceId",
  "groupId",
]);

export function dimensionOrNull(value: number | undefined): number | null {
  return value !== undefined && Number.isInteger(value) && value >= 1 && value <= 7680
    ? value
    : null;
}

export function frameRateOrNull(value: number | undefined): number | null {
  return value !== undefined && value > 0 && value <= 240 ? value : null;
}

/** Also rounds to 0.1 ms, the precision used in the specification. */
export function millisOrNull(value: number | undefined): number | null {
  if (value === undefined) return null;
  const rounded = Math.round(value * 10) / 10;
  return rounded >= 0 && rounded <= 120_000 ? rounded : null;
}

/** Names of the camera controls, without their values. */
export function controlNames(capabilities: object): string[] {
  return Object.keys(capabilities)
    .filter((name) => !NOT_CONTROLS.has(name) && /^[A-Za-z]{1,64}$/.test(name))
    .slice(0, MAX_CONTROLS);
}
