import {
  type Camera,
  type CaptureResult,
  deleteMeasurement,
  LacreError,
  type MeasurementConsent,
  type Measurements,
  openCamera,
  type Progress,
} from "lacre-sdk";
import { renderMeasurements } from "./measurements";
import { errorMessages, maybeStored, reasonMessages, unknownError } from "./messages";

function element<T extends HTMLElement>(id: string, type: new () => T): T {
  const found = document.getElementById(id);
  if (!(found instanceof type)) throw new Error(`missing element #${id}`);
  return found;
}

const video = element("preview", HTMLVideoElement);
const frameEmpty = element("frame-empty", HTMLDivElement);
const openButton = element("open", HTMLButtonElement);
const tape = element("tape", HTMLDivElement);
const statusText = element("status", HTMLParagraphElement);
const errorText = element("error", HTMLParagraphElement);
const controls = element("controls", HTMLFormElement);
const cameraSelect = element("camera", HTMLSelectElement);
const consent = element("consent", HTMLInputElement);
const consentDetails = element("consent-details", HTMLDivElement);
const kinds = element("kinds", HTMLFieldSetElement);
const kindError = element("kind-error", HTMLParagraphElement);
const captureButton = element("capture", HTMLButtonElement);
const result = element("result", HTMLDivElement);
const resultTitle = element("result-title", HTMLHeadingElement);
const integrity = element("integrity", HTMLDivElement);
const integrityTitle = element("integrity-title", HTMLHeadingElement);
const integrityText = element("integrity-text", HTMLParagraphElement);
const stored = element("stored", HTMLDivElement);
const notStored = element("not-stored", HTMLParagraphElement);
const code = element("code", HTMLElement);
const copyButton = element("copy", HTMLButtonElement);
const copyStatus = element("copy-status", HTMLParagraphElement);
const againButton = element("again", HTMLButtonElement);
const measurementsBlock = element("measurements", HTMLDetailsElement);
const measurementsContent = element("measurements-content", HTMLDivElement);
const deleteForm = element("delete", HTMLFormElement);
const deleteCode = element("delete-code", HTMLInputElement);
const deleteStatus = element("delete-status", HTMLParagraphElement);

let camera: Camera | undefined;
/** Camera chosen by the person, reused when it is opened again. */
let chosenCamera: string | undefined;

function messageFor(error: unknown): string {
  return error instanceof LacreError ? errorMessages[error.code] : unknownError;
}

function setTape(state: "idle" | "closing" | "intact" | "broken", closed = 0): void {
  tape.dataset.state = state;
  for (const [i, segment] of [...tape.children].entries()) {
    segment.classList.toggle("closed", i < closed);
  }
}

function showError(message: string): void {
  errorText.textContent = message;
  errorText.hidden = false;
}

/** Closes the camera and leaves only the button that opens it again. */
function releaseCamera(): void {
  camera?.close();
  camera = undefined;
  frameEmpty.hidden = false;
  openButton.hidden = true;
  controls.hidden = true;
  againButton.hidden = false;
}

async function listCameras(): Promise<void> {
  const current = (video.srcObject as MediaStream).getVideoTracks()[0]!.getSettings().deviceId;
  const devices = await navigator.mediaDevices.enumerateDevices();
  const options = devices
    .filter((device) => device.kind === "videoinput")
    .map((device, i) => {
      const selected = device.deviceId === current;
      return new Option(device.label || `Câmera ${i + 1}`, device.deviceId, selected, selected);
    });
  cameraSelect.replaceChildren(...options);
}

async function open(): Promise<void> {
  openButton.disabled = againButton.disabled = cameraSelect.disabled = captureButton.disabled = true;
  errorText.hidden = result.hidden = measurementsBlock.hidden = true;
  setTape("idle");
  statusText.textContent = "Abrindo a câmera…";
  let opened = false;
  try {
    camera?.close();
    camera = undefined;
    camera = await openCamera(video, { deviceId: chosenCamera });
    await listCameras();
    frameEmpty.hidden = true;
    againButton.hidden = true;
    controls.hidden = false;
    statusText.textContent = "Câmera aberta. A captura ainda não começou.";
    opened = true;
  } catch (error) {
    // A camera that was unplugged must not block the next attempt.
    chosenCamera = undefined;
    releaseCamera();
    statusText.textContent = "";
    showError(messageFor(error));
  } finally {
    openButton.disabled = againButton.disabled = cameraSelect.disabled = captureButton.disabled = false;
  }
  // The button that had the focus is gone.
  (opened ? cameraSelect : againButton).focus();
}

function showProgress(progress: Progress): void {
  switch (progress.stage) {
    case "session":
      setTape("closing", 1);
      statusText.textContent = "Criando a sessão…";
      break;
    case "challenge":
      setTape("closing", 1 + progress.step);
      statusText.textContent = `Trocando a resolução da câmera: ${progress.step} de ${progress.steps}…`;
      break;
    case "photo":
      setTape("closing", 6);
      statusText.textContent = "Tirando a foto…";
      break;
    case "upload":
      setTape("closing", 7);
      statusText.textContent = "Enviando e conferindo…";
      break;
  }
}

function showResult({ integrity: verdict, reasons, deletionCode }: CaptureResult, consented: boolean): void {
  const intact = verdict === "valid";
  setTape(intact ? "intact" : "broken", 7);
  integrity.dataset.state = intact ? "intact" : "broken";
  integrityTitle.textContent = intact ? "Envio íntegro" : "Envio recusado";
  integrityText.textContent = intact
    ? "A imagem, a resposta da câmera e o envio pertencem à mesma sessão e chegaram sem alteração."
    : reasons.map((reason) => reasonMessages[reason] ?? `Motivo: ${reason}.`).join(" ");
  statusText.textContent = intact
    ? "Captura concluída: envio íntegro, origem não verificada."
    : "Captura concluída: envio recusado, origem não verificada.";

  stored.hidden = deletionCode === undefined;
  code.textContent = deletionCode ?? "";
  copyStatus.textContent = "";
  notStored.hidden = !consented || deletionCode !== undefined;
  result.hidden = false;
  resultTitle.focus();
}

function readConsent(): MeasurementConsent | undefined {
  if (!consent.checked) return undefined;
  const kind = new FormData(controls).get("kind");
  return kind === null ? undefined : { cameraKind: kind as MeasurementConsent["cameraKind"] };
}

async function capture(): Promise<void> {
  const measurement = readConsent();
  if (consent.checked && !measurement) {
    kindError.textContent = "Escolha uma das opções ou desmarque a contribuição.";
    kinds.querySelector("input")!.focus();
    return;
  }
  if (!camera) return;

  let measurements: Measurements | undefined;
  let uploading = false;
  controls.inert = true;
  controls.classList.add("busy");
  errorText.hidden = true;
  try {
    const outcome = await camera.capture({
      measurement,
      onProgress: (progress) => {
        uploading = progress.stage === "upload";
        showProgress(progress);
      },
      onMeasurements: (measured) => (measurements = measured),
    });
    releaseCamera();
    showResult(outcome, measurement !== undefined);
  } catch (error) {
    releaseCamera();
    setTape("idle");
    statusText.textContent = "";
    const answerLost =
      uploading &&
      error instanceof LacreError &&
      (error.code === "NETWORK_ERROR" || error.code === "SERVER_ERROR");
    showError(measurement && answerLost ? `${messageFor(error)} ${maybeStored}` : messageFor(error));
  } finally {
    controls.inert = false;
    controls.classList.remove("busy");
    // Each capture asks for consent again.
    controls.reset();
    updateConsent();
  }
  if (measurements) {
    measurementsContent.replaceChildren(...renderMeasurements(measurements));
    measurementsBlock.hidden = false;
  }
}

function updateConsent(): void {
  consentDetails.hidden = !consent.checked;
  kindError.textContent = "";
}

async function copyCode(): Promise<void> {
  try {
    await navigator.clipboard.writeText(code.textContent);
    copyStatus.textContent = "Código copiado.";
  } catch {
    copyStatus.textContent = "Não foi possível copiar. Selecione o código e copie manualmente.";
  }
}

async function deleteStored(): Promise<void> {
  const value = deleteCode.value.trim();
  if (value === "") {
    deleteStatus.textContent = "Digite o código que você recebeu depois da captura.";
    deleteCode.focus();
    return;
  }
  deleteStatus.textContent = "Apagando…";
  try {
    if (await deleteMeasurement(value)) {
      deleteStatus.textContent = "Medição apagada.";
      deleteCode.value = "";
    } else {
      deleteStatus.textContent =
        "Nenhuma medição tem esse código. Confira se ele está completo ou se ela já foi apagada.";
    }
  } catch (error) {
    const lost = error instanceof LacreError && error.code === "NETWORK_ERROR";
    deleteStatus.textContent = lost
      ? "O servidor não respondeu. Confira a conexão e tente apagar de novo."
      : "O servidor falhou e a medição pode não ter sido apagada. Tente de novo em alguns minutos.";
  }
}

openButton.addEventListener("click", () => void open());
againButton.addEventListener("click", () => void open());
cameraSelect.addEventListener("change", () => {
  chosenCamera = cameraSelect.value;
  void open();
});
consent.addEventListener("change", updateConsent);
kinds.addEventListener("change", () => (kindError.textContent = ""));
controls.addEventListener("submit", (event) => {
  event.preventDefault();
  void capture();
});
copyButton.addEventListener("click", () => void copyCode());
deleteForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void deleteStored();
});

window.addEventListener("pagehide", () => camera?.close());
// A page restored from the back/forward cache would show a closed camera.
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});
