import type { Requested, Step } from "./envelope";
import { cameraError, isOverconstrained, LacreError } from "./errors";
import { computeRhythm, type Frame, sameResolution, type Size, watchFrames } from "./frames";
import { dimensionOrNull, frameRateOrNull, millisOrNull } from "./limits";
import { waitFor } from "./wait";

const STEP_TIMEOUT_MS = 5000;
const RHYTHM_MS = 1200;

export interface CameraSource {
  video: HTMLVideoElement;
  track: MediaStreamTrack;
  /** Set while an applyConstraints() call has not settled, even if it timed out. */
  applying: boolean;
}

/** Wraps applyConstraints() so that two calls never overlap. */
export async function applyConstraints(
  source: CameraSource,
  constraints: MediaTrackConstraints,
): Promise<void> {
  if (source.applying) {
    throw new LacreError("CAMERA_UNAVAILABLE", "The camera is stuck on an earlier request");
  }
  source.applying = true;
  try {
    await source.track.applyConstraints(constraints);
  } catch (error) {
    if (source.track.readyState === "ended") {
      throw new LacreError("CAMERA_LOST", "The camera stopped", { cause: error });
    }
    throw error;
  } finally {
    source.applying = false;
  }
}

/** Resolution reported by the camera, or by the video if the camera omits it. */
export function currentSize({ track, video }: CameraSource): Size {
  const { width, height } = track.getSettings();
  return { width: width ?? video.videoWidth, height: height ?? video.videoHeight };
}

function stepConstraints({ width, height, frameRate }: Requested): MediaTrackConstraints {
  const constraints: MediaTrackConstraints & { resizeMode?: ConstrainDOMString } = {
    width: { exact: width },
    height: { exact: height },
    frameRate: { ideal: frameRate },
  };
  if ("resizeMode" in navigator.mediaDevices.getSupportedConstraints()) {
    constraints.resizeMode = { exact: "none" };
  }
  return constraints;
}

function changeResolution(
  source: CameraSource,
  requested: Requested,
  signal: AbortSignal,
): Promise<Pick<Step, "outcome" | "switchMs">> {
  const { video } = source;
  const alreadyThere = sameResolution(
    { width: video.videoWidth, height: video.videoHeight },
    requested,
  );
  return waitFor(signal, (resolve, reject) => {
    let applied = false;
    let seen = false;
    let switchMs: number | null = null;
    const start = performance.now();

    const check = () => {
      if (applied && seen && sameResolution(currentSize(source), requested)) {
        resolve({ outcome: "accepted", switchMs });
      }
    };
    // Watching starts first: the new frame may come before the promise resolves.
    const stopWatching = watchFrames(video, (size, frame) => {
      if (!seen && sameResolution(size, requested)) {
        seen = true;
        if (frame && !alreadyThere) switchMs = millisOrNull(frame.at - start);
      }
      check();
    });
    const timer = setTimeout(
      () => resolve({ outcome: "timeout", switchMs: null }),
      STEP_TIMEOUT_MS,
    );
    applyConstraints(source, stepConstraints(requested)).then(
      () => {
        applied = true;
        check();
      },
      (error: unknown) => {
        if (isOverconstrained(error)) resolve({ outcome: "refused", switchMs: null });
        else reject(cameraError(error));
      },
    );
    return () => {
      stopWatching();
      clearTimeout(timer);
    };
  });
}

function collectFrames(video: HTMLVideoElement, signal: AbortSignal): Promise<Frame[]> {
  return waitFor(signal, (resolve) => {
    const frames: Frame[] = [];
    const stopWatching = watchFrames(video, (_size, frame) => {
      if (frame) frames.push(frame);
    });
    const timer = setTimeout(() => resolve(frames), RHYTHM_MS);
    return () => {
      stopWatching();
      clearTimeout(timer);
    };
  });
}

export async function runStep(
  source: CameraSource,
  requested: Requested,
  signal: AbortSignal,
): Promise<Step> {
  const { outcome, switchMs } = await changeResolution(source, requested, signal);
  const size = currentSize(source);
  const width = dimensionOrNull(size.width);
  const height = dimensionOrNull(size.height);
  if (width === null || height === null) {
    throw new LacreError("CAMERA_UNAVAILABLE", "The camera reported an invalid resolution");
  }
  const frameRate = frameRateOrNull(source.track.getSettings().frameRate);
  const rhythm = computeRhythm(await collectFrames(source.video, signal));
  return {
    requested,
    outcome,
    obtained: { width, height, frameRate },
    switchMs,
    intervalMedianMs: millisOrNull(rhythm?.medianMs),
    intervalStdDevMs: millisOrNull(rhythm?.stdDevMs),
  };
}
