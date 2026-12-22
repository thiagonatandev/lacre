import { applyConstraints, type CameraSource, currentSize } from "./challenge";
import { cameraError, LacreError } from "./errors";
import { sameResolution, type Size, watchFrames } from "./frames";
import { waitFor } from "./wait";

const LONG_SIDE = 1280;
const SHORT_SIDE = 720;
const MAX_BYTES = 2 * 1024 * 1024;
const QUALITIES = [0.92, 0.8, 0.6, 0.4];
const FRAME_TIMEOUT_MS = 5000;

/** Largest size within 1280x720 (or 720x1280) that neither enlarges nor distorts. */
export function photoSize({ width, height }: Size): Size {
  const scale = Math.min(
    1,
    LONG_SIDE / Math.max(width, height),
    SHORT_SIDE / Math.min(width, height),
  );
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/**
 * Leaves the resolution of the last step and draws the next frame. The camera
 * is no longer needed once this resolves.
 */
export async function drawPhoto(
  source: CameraSource,
  signal: AbortSignal,
): Promise<HTMLCanvasElement> {
  await waitFor<void>(signal, (resolve, reject) => {
    let applied = false;
    const stopWatching = watchFrames(source.video, (size) => {
      if (applied && sameResolution(size, currentSize(source))) resolve();
    });
    const timer = setTimeout(
      () => reject(new LacreError("CAMERA_UNAVAILABLE", "The camera sent no frame for the photo")),
      FRAME_TIMEOUT_MS,
    );
    applyConstraints(source, {
      width: { ideal: LONG_SIDE },
      height: { ideal: SHORT_SIDE },
    }).then(
      () => {
        applied = true;
      },
      (error: unknown) => reject(cameraError(error)),
    );
    return () => {
      stopWatching();
      clearTimeout(timer);
    };
  });

  const { video } = source;
  const size = photoSize({ width: video.videoWidth, height: video.videoHeight });
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) throw new LacreError("CAMERA_UNAVAILABLE", "The photo could not be drawn");
  context.drawImage(video, 0, 0, size.width, size.height);
  return canvas;
}

export async function encodeJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  for (const quality of QUALITIES) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality),
    );
    if (blob && blob.size <= MAX_BYTES) return blob;
  }
  throw new LacreError("CAMERA_UNAVAILABLE", "The photo could not be encoded within 2 MB");
}
