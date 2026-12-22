import { expect, type Page, test as base } from "@playwright/test";

declare global {
  interface Window {
    tracks: MediaStreamTrack[];
    lostCode: string;
    reportViolation(text: string): void;
  }
}

// Every test also checks that the page obeys its CSP and stays on its origin.
const test = base.extend<{ strictPage: void }>({
  strictPage: [
    async ({ page, baseURL }, use) => {
      const problems: string[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).origin !== baseURL) problems.push(`request to ${request.url()}`);
      });
      page.on("pageerror", (error) => problems.push(`exception: ${error.message}`));
      page.on("console", (message) => {
        if (message.text().includes("Content Security Policy")) problems.push(message.text());
      });
      await page.exposeFunction("reportViolation", (text: string) => problems.push(text));
      await page.addInitScript(() => {
        document.addEventListener("securitypolicyviolation", (event) =>
          window.reportViolation(`${event.violatedDirective} blocked ${event.blockedURI}`),
        );
        window.tracks = [];
        const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (constraints) => {
          const stream = await original(constraints);
          window.tracks.push(...stream.getTracks());
          return stream;
        };
      });
      await use();
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

const status = (page: Page) => page.locator("#status");
const consent = (page: Page) => page.getByLabel("Quero contribuir com as medições desta captura");
const trackStates = (page: Page) => page.evaluate(() => window.tracks.map((track) => track.readyState));

async function openCamera(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "Abrir a câmera" }).click();
  await expect(status(page)).toHaveText("Câmera aberta. A captura ainda não começou.");
}

async function capture(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Fazer a captura" }).click();
  await expect(page.getByRole("heading", { name: "Resultado" })).toBeFocused({ timeout: 25_000 });
}

/** Changes the form of the capture on its way to the server. */
async function tamper(page: Page, change: "image" | "measurement"): Promise<void> {
  await page.addInitScript((change) => {
    const original = window.fetch.bind(window);
    window.fetch = (url, init) => {
      if (init?.body instanceof FormData) {
        if (change === "image") {
          init.body.set("image", new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0x00])]));
        } else {
          init.body.delete("measurement");
        }
      }
      return original(url, init);
    };
  }, change);
}

test("a capture without consent", async ({ page, context }) => {
  await openCamera(page);
  await expect(consent(page)).not.toBeChecked();
  await expect(page.locator("#consent-details")).toBeHidden();
  await expect(page.getByText("Os resultados podem ser publicados de forma agregada")).toBeVisible();
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    const target = document.getElementById("status")!;
    new MutationObserver(() => seen.push(target.textContent)).observe(target, { childList: true });
  });
  await capture(page);

  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([
    "Criando a sessão…",
    ...[1, 2, 3, 4].map((step) => `Trocando a resolução da câmera: ${step} de 4…`),
    "Tirando a foto…",
    "Enviando e conferindo…",
    "Captura concluída: envio íntegro, origem não verificada.",
  ]);
  await expect(page.getByRole("heading", { name: "Envio íntegro" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Origem não verificada" })).toBeVisible();
  await expect(page.locator("#stored")).toBeHidden();
  await expect(page.locator("#not-stored")).toBeHidden();
  await expect(page.locator("main")).not.toContainText(/câmera verificada|pessoa real|seguro/i);

  const measurements = page.locator("#measurements");
  await expect(measurements).not.toHaveAttribute("open");
  await measurements.locator("summary").click();
  await expect(measurements.getByRole("heading", { level: 3 })).toHaveCount(5);
  await expect(measurements).toContainText("Tempo de troca");

  expect(await trackStates(page)).toEqual(["ended"]);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  expect(await context.cookies()).toEqual([]);
});

test("a capture with consent, and its deletion", async ({ page, context }) => {
  await context.grantPermissions(["camera", "clipboard-read", "clipboard-write"]);
  await openCamera(page);
  await consent(page).check();
  await page.getByLabel("Virtual, como OBS ou Iriun").check();
  await capture(page);

  await expect(page.getByRole("heading", { name: "Suas medições foram gravadas" })).toBeVisible();
  const code = await page.locator("#code").textContent();
  expect(code).toMatch(/^[A-Za-z0-9_-]{22}$/);
  await page.getByRole("button", { name: "Copiar código" }).click();
  await expect(page.locator("#copy-status")).toHaveText("Código copiado.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code);

  const deletion = page.locator("#delete-status");
  for (const message of ["Medição apagada.", /^Nenhuma medição tem esse código/]) {
    await page.getByLabel("Código recebido depois da captura").fill(` ${code} `);
    await page.getByRole("button", { name: "Apagar medição" }).click();
    await expect(deletion).toHaveText(message);
  }
});

test("consent without the kind of camera does not start", async ({ page }) => {
  await openCamera(page);
  await consent(page).check();
  await expect(page.locator("#consent-details")).toContainText("180 dias");
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Fazer a captura" }).click();
  await expect(page.locator("#kind-error")).toHaveText("Escolha uma das opções ou desmarque a contribuição.");
  await expect(page.getByRole("radio").first()).toBeFocused();
  await expect(status(page)).toHaveText("Câmera aberta. A captura ainda não começou.");
  await consent(page).uncheck();
  await expect(page.locator("#consent-details")).toBeHidden();
});

test("consent without a stored measurement says so", async ({ page }) => {
  await tamper(page, "measurement");
  await openCamera(page);
  await consent(page).check();
  await page.getByLabel("Não sei").check();
  await capture(page);
  await expect(page.getByRole("heading", { name: "Envio íntegro" })).toBeVisible();
  await expect(page.locator("#not-stored")).toBeVisible();
  await expect(page.locator("#stored")).toBeHidden();

  // The next capture asks for consent again.
  await page.getByRole("button", { name: "Abrir a câmera de novo" }).click();
  await expect(consent(page)).toBeVisible();
  await expect(consent(page)).not.toBeChecked();
});

const MAYBE_STORED =
  "Não sabemos se a sua medição foi gravada. Se foi, ela não contém a imagem nem o nome da câmera, " +
  "não pode ser apagada por código e será excluída em 180 dias.";

/** Lets the request reach the server, then loses or replaces its answer. */
async function loseAnswer(page: Page, path: RegExp, loss: "network" | "server"): Promise<void> {
  await page.addInitScript(
    ({ path, loss }) => {
      const original = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        const response = await original(url, init);
        if (!new RegExp(path).test(String(url))) return response;
        window.lostCode = (await response.json()).deletionCode;
        if (loss === "network") throw new TypeError("connection lost");
        return new Response("bad gateway", { status: 502 });
      };
    },
    { path: path.source, loss },
  );
}

for (const [loss, message] of [
  ["network", "O servidor não respondeu."],
  ["server", "O servidor falhou"],
] as const) {
  test(`a ${loss} failure after storing says the measurement may exist`, async ({ page }) => {
    await loseAnswer(page, /\/capture$/, loss);
    await openCamera(page);
    await consent(page).check();
    await page.getByLabel("Não sei").check();
    await page.getByRole("button", { name: "Fazer a captura" }).click();
    const error = page.locator("#error");
    await expect(error).toContainText(MAYBE_STORED, { timeout: 25_000 });
    await expect(error).toContainText(message);
    await expect(page.locator("#result")).toBeHidden();

    // Deleting with the code the page never saw proves that it was stored.
    await page.getByLabel("Código recebido depois da captura").fill(await page.evaluate(() => window.lostCode));
    await page.getByRole("button", { name: "Apagar medição" }).click();
    await expect(page.locator("#delete-status")).toHaveText("Medição apagada.");
  });
}

test("a lost answer without consent does not mention measurements", async ({ page }) => {
  await loseAnswer(page, /\/capture$/, "network");
  await openCamera(page);
  await page.getByRole("button", { name: "Fazer a captura" }).click();
  await expect(page.locator("#error")).toHaveText(/^O servidor não respondeu\./, { timeout: 25_000 });
  await expect(page.locator("#error")).not.toContainText("medição");
});

test("a failure before the upload does not mention measurements", async ({ page }) => {
  await loseAnswer(page, /\/sessions$/, "network");
  await openCamera(page);
  await consent(page).check();
  await page.getByLabel("Não sei").check();
  await page.getByRole("button", { name: "Fazer a captura" }).click();
  await expect(page.locator("#error")).toHaveText(/^O servidor não respondeu\./);
  await expect(page.locator("#error")).not.toContainText("medição");
});

test("a refused upload shows its reason", async ({ page }) => {
  await tamper(page, "image");
  await openCamera(page);
  await capture(page);
  await expect(page.getByRole("heading", { name: "Envio recusado" })).toBeVisible();
  await expect(page.locator("#integrity-text")).toHaveText("A imagem que chegou não é a mesma que foi assinada.");
  await expect(page.getByRole("heading", { name: "Origem não verificada" })).toBeVisible();
  expect(await trackStates(page)).toEqual(["ended"]);
});

test("a denied permission shows how to go on", async ({ page, context }) => {
  await context.clearPermissions();
  await page.goto("/");
  await page.getByRole("button", { name: "Abrir a câmera" }).click();
  await expect(page.locator("#error")).toHaveText(/^O navegador não liberou a câmera\./);
  await context.grantPermissions(["camera"]);
  await page.getByRole("button", { name: "Abrir a câmera de novo" }).click();
  await expect(page.getByRole("button", { name: "Fazer a captura" })).toBeVisible();
  await expect(page.locator("#error")).toBeHidden();
});

test("an interrupted capture releases the camera", async ({ page }) => {
  await openCamera(page);
  await page.getByRole("button", { name: "Fazer a captura" }).click();
  await expect(status(page)).toContainText("1 de 4");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("#error")).toHaveText(/porque a página saiu da tela/);
  expect(await trackStates(page)).toEqual(["ended"]);
});

test("another camera can be chosen", async ({ page }) => {
  await openCamera(page);
  const cameras = page.getByLabel("Câmera", { exact: true });
  await expect(cameras.locator("option")).toHaveCount(2);
  const other = await cameras.locator("option:not(:checked)").getAttribute("value");
  await cameras.selectOption(other);
  await expect.poll(() => trackStates(page)).toEqual(["ended", "live"]);
  await expect(cameras).toBeEnabled();
  await expect(cameras).toHaveValue(other!);
  expect(await page.evaluate(() => window.tracks[1]!.getSettings().deviceId)).toBe(other);
});

test("leaving the page releases the camera", async ({ page }) => {
  await openCamera(page);
  const states = await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    return window.tracks.map((track) => track.readyState);
  });
  expect(states).toEqual(["ended"]);
});

test("nothing scrolls sideways at 360 px", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  await openCamera(page);
  await consent(page).check();
  await page.getByLabel("Não sei").check();
  expect(await overflow()).toBeLessThanOrEqual(0);
  await capture(page);
  await page.locator("#measurements summary").click();
  await page.evaluate(() => {
    document.getElementById("stored")!.hidden = false;
    document.getElementById("code")!.textContent = "W".repeat(22);
  });
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.goto("/privacidade.html");
  expect(await overflow()).toBeLessThanOrEqual(0);
});

test("the keyboard reaches the main controls", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Privacidade" })).toBeFocused();
  await page.keyboard.press("Tab");
  const open = page.getByRole("button", { name: "Abrir a câmera" });
  await expect(open).toBeFocused();
  expect(await open.evaluate((button) => getComputedStyle(button).outlineStyle)).toBe("solid");
  await page.keyboard.press("Enter");
  await expect(consent(page)).toBeVisible();
  await expect(page.getByLabel("Câmera", { exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await expect(consent(page)).toBeChecked();
});

test("the privacy page opens and leads to the deletion", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Privacidade" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacidade na demo");
  await expect(page.locator("body")).not.toContainText(/[[\]]/);
  await page.getByRole("link", { name: "Apagar uma medição" }).click();
  await expect(page.getByRole("heading", { name: "Apagar uma medição" })).toBeInViewport();
});
