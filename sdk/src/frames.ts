export interface Size {
  width: number;
  height: number;
}

export interface Frame {
  /** When the frame callback ran, on the performance.now() clock. */
  at: number;
  captureTime?: number;
  presentedFrames: number;
}

export interface Rhythm {
  medianMs: number;
  stdDevMs: number;
}

/** Compares sizes in either orientation, since phones may rotate frames. */
export function sameResolution(a: Size, b: Size): boolean {
  return (
    (a.width === b.width && a.height === b.height) || (a.width === b.height && a.height === b.width)
  );
}

export function supportsFrameCallback(video: HTMLVideoElement): boolean {
  return "requestVideoFrameCallback" in video;
}

/**
 * Calls `onFrame` for every new frame until the returned function is called.
 * Without requestVideoFrameCallback, new frames are only noticed by polling and
 * carry no timing.
 */
export function watchFrames(
  video: HTMLVideoElement,
  onFrame: (size: Size, frame: Frame | null) => void,
): () => void {
  if (!supportsFrameCallback(video)) {
    let last = video.currentTime;
    const timer = setInterval(() => {
      if (video.currentTime === last) return;
      last = video.currentTime;
      onFrame({ width: video.videoWidth, height: video.videoHeight }, null);
    }, 50);
    return () => clearInterval(timer);
  }

  let handle = 0;
  const request = () => {
    handle = video.requestVideoFrameCallback((at, metadata) => {
      request();
      // Not the size in metadata, which ignores the scaling done by the browser.
      onFrame({ width: video.videoWidth, height: video.videoHeight }, {
        at,
        captureTime: metadata.captureTime,
        presentedFrames: metadata.presentedFrames,
      });
    });
  };
  request();
  return () => video.cancelVideoFrameCallback(handle);
}

/**
 * Rhythm of the frames, or null with fewer than two usable intervals. Missed
 * frames are skipped, because the interval across them is not the camera's.
 */
export function computeRhythm(frames: readonly Frame[]): Rhythm | null {
  const captureTimes = frames.map((frame) => frame.captureTime);
  const times = captureTimes.every((time) => time !== undefined)
    ? captureTimes
    : frames.map((frame) => frame.at);

  const intervals: number[] = [];
  for (let i = 1; i < frames.length; i++) {
    if (frames[i]!.presentedFrames === frames[i - 1]!.presentedFrames + 1) {
      intervals.push(times[i]! - times[i - 1]!);
    }
  }
  if (intervals.length < 2) return null;

  const sorted = [...intervals].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  const medianMs =
    sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
  const mean = intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
  const variance = intervals.reduce((sum, value) => sum + (value - mean) ** 2, 0) / intervals.length;
  return { medianMs, stdDevMs: Math.sqrt(variance) };
}
