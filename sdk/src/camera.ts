import { type CameraSource, runStep } from "./challenge";
import { buildContent, type Environment, SDK_VERSION, signContent, type Step } from "./envelope";
import { cameraError, LacreError } from "./errors";
import { controlNames, dimensionOrNull, frameRateOrNull, millisOrNull } from "./limits";
import { drawPhoto, encodeJpeg } from "./photo";
import {
  type CaptureResult,
  createSession,
  type MeasurementConsent,
  sendCapture,
} from "./server";
import { waitFor } from "./wait";

const OPEN_TIMEOUT_MS = 10_000;

export type Progress =
  | { stage: "session" | "photo" | "upload" }
  | { stage: "challenge"; step: number; steps: number };

/** What a capture measured, as sent to the server for validation. */
export interface Measurements {
  steps: Step[];
  environment: Environment;
}

export interface CaptureOptions {
  onProgress?: (progress: Progress) => void;
  onMeasurements?: (measurements: Measurements) => void;
  /** Pass it only if the person agreed to have the measurements stored. */
  measurement?: MeasurementConsent;
}

export interface OpenOptions {
  /** Origin of the LACRE server. Defaults to the page's own. */
  baseUrl?: string;
  /** Camera to open, from enumerateDevices(). It is never sent to the server. */
  deviceId?: string;
}

export interface Camera {
  /**
   * Runs one whole capture. A capture refused by the server is a result with
   * integrity "invalid"; every other failure rejects with a LacreError.
   */
  capture(options?: CaptureOptions): Promise<CaptureResult>;
  close(): void;
}

/** False whenever the browser cannot tell. */
async function hasCameraPermission(): Promise<boolean> {
  try {
    const status = await navigator.permissions.query({ name: "camera" as PermissionName });
    return status.state === "granted";
  } catch {
    return false;
  }
}

function readEnvironment(track: MediaStreamTrack, openMs: number | null): Environment {
  // Not available in every browser.
  const capabilities = "getCapabilities" in track ? track.getCapabilities() : {};
  return {
    sdkVersion: SDK_VERSION,
    openMs,
    maxWidth: dimensionOrNull(capabilities.width?.max),
    maxHeight: dimensionOrNull(capabilities.height?.max),
    maxFrameRate: frameRateOrNull(capabilities.frameRate?.max),
    exposedControls: controlNames(capabilities),
  };
}

function stopStream(video: HTMLVideoElement, stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
  if (video.srcObject === stream) video.srcObject = null;
}

/** Shows the stream in the video and resolves once it is playing. */
async function startPreview(video: HTMLVideoElement, stream: MediaStream): Promise<void> {
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  // play() stays pending while the camera sends no frames.
  await waitFor<void>(new AbortController().signal, (resolve, reject) => {
    const timer = setTimeout(
      () => reject(new LacreError("CAMERA_UNAVAILABLE", "The camera sent no frames")),
      OPEN_TIMEOUT_MS,
    );
    video.play().then(resolve, reject);
    return () => clearTimeout(timer);
  });
}

/** Asks for the camera and shows its preview in `video`. */
export async function openCamera(
  video: HTMLVideoElement,
  { baseUrl = "", deviceId }: OpenOptions = {},
): Promise<Camera> {
  if (!window.isSecureContext) {
    throw new LacreError("INSECURE_CONTEXT", "The camera requires HTTPS");
  }
  // With a permission prompt, the time would include the person's decision.
  const measureOpening = await hasCameraPermission();
  const start = performance.now();
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        ...(deviceId === undefined ? { facingMode: "user" } : { deviceId: { exact: deviceId } }),
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
  } catch (error) {
    throw cameraError(error);
  }
  try {
    await startPreview(video, stream);
  } catch (error) {
    stopStream(video, stream);
    throw cameraError(error);
  }
  const openMs = measureOpening ? millisOrNull(performance.now() - start) : null;

  const track = stream.getVideoTracks()[0]!;
  const source: CameraSource = { video, track, applying: false };
  const environment = readEnvironment(track, openMs);
  let closed = false;
  let capturing = false;
  let interruption = new AbortController();

  const interrupt = (code: "CAMERA_LOST" | "PAGE_HIDDEN", message: string) =>
    interruption.abort(new LacreError(code, message));

  /** Runs `work` and rejects as soon as the page is hidden or the camera stops. */
  async function whileCameraIsNeeded<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    interruption = new AbortController();
    const onEnded = () => interrupt("CAMERA_LOST", "The camera stopped");
    const onVisibility = () => {
      if (document.visibilityState === "hidden") interrupt("PAGE_HIDDEN", "The page was hidden");
    };
    track.addEventListener("ended", onEnded);
    document.addEventListener("visibilitychange", onVisibility);
    try {
      if (track.readyState === "ended") onEnded();
      onVisibility();
      interruption.signal.throwIfAborted();
      return await work(interruption.signal);
    } finally {
      track.removeEventListener("ended", onEnded);
      document.removeEventListener("visibilitychange", onVisibility);
    }
  }

  async function runCapture({
    onProgress: report = () => {},
    onMeasurements,
    measurement,
  }: CaptureOptions): Promise<CaptureResult> {
    const { privateKey, session, steps, canvas } = await whileCameraIsNeeded(async (signal) => {
      report({ stage: "session" });
      const keys = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign", "verify"],
      );
      const session = await createSession(baseUrl, keys.publicKey, signal);
      const requests = session.challenge.steps;
      const steps: Step[] = [];
      for (const requested of requests) {
        report({ stage: "challenge", step: steps.length + 1, steps: requests.length });
        steps.push(await runStep(source, requested, signal));
      }
      report({ stage: "photo" });
      const canvas = await drawPhoto(source, signal);
      return { privateKey: keys.privateKey, session, steps, canvas };
    });

    const image = await encodeJpeg(canvas);
    const envelope = await signContent(
      await buildContent(session, image, steps, environment),
      privateKey,
    );
    onMeasurements?.({ steps, environment });
    report({ stage: "upload" });
    return sendCapture(baseUrl, session.sessionId, envelope, image, measurement);
  }

  return {
    async capture(options = {}) {
      if (closed) throw new LacreError("CAMERA_LOST", "The camera was closed");
      if (capturing) throw new LacreError("BUSY", "A capture is already running");
      capturing = true;
      try {
        return await runCapture(options);
      } finally {
        capturing = false;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      // stop() does not fire "ended", so a running capture is told here.
      interrupt("CAMERA_LOST", "The camera was closed");
      stopStream(video, stream);
    },
  };
}
