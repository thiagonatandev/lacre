import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSession, deleteMeasurement, sendCapture } from "../src/server";

const VALID = { integrity: "valid", origin: "unverified", reasons: [] };
const image = new Blob(["image"]);

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Never answers, but respects the signal, as fetch does. */
function hang(_url: unknown, init?: RequestInit): Promise<never> {
  return new Promise((_resolve, reject) => {
    init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
  });
}

async function newPublicKey(): Promise<CryptoKey> {
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  return (await crypto.subtle.generateKey(algorithm, false, ["sign", "verify"])).publicKey;
}

const calls: [string, () => Promise<unknown>][] = [
  ["createSession", async () => createSession("", await newPublicKey(), new AbortController().signal)],
  ["sendCapture", () => sendCapture("", "id", "envelope", image)],
  ["deleteMeasurement", () => deleteMeasurement("code")],
];

it.each(calls)("%s gives up after 30 s, without a retry", async (_name, call) => {
  vi.useFakeTimers();
  fetchMock.mockImplementation(hang);
  let settled = false;
  const result = call().catch((error: unknown) => error);
  void result.then(() => (settled = true));
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

  // waitFor() advances the fake clock a little, so 1 s is left as margin.
  await vi.advanceTimersByTimeAsync(29_000);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await result).toMatchObject({ code: "NETWORK_ERROR" });
  expect(fetchMock).toHaveBeenCalledOnce();
});

it("also limits a response whose body never ends", async () => {
  vi.useFakeTimers();
  fetchMock.mockImplementation(async (url, init) => {
    return { status: 200, text: () => hang(url, init) } as unknown as Response;
  });
  const result = sendCapture("", "id", "envelope", image).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await result).toMatchObject({ code: "NETWORK_ERROR" });
});

it("leaves no timer behind", async () => {
  vi.useFakeTimers();
  fetchMock.mockResolvedValue(Response.json(VALID));
  await sendCapture("", "id", "envelope", image);
  expect(vi.getTimerCount()).toBe(0);
});

it("sends the measurement part only with consent", async () => {
  fetchMock.mockImplementation(async () => Response.json(VALID));
  await sendCapture("", "id", "envelope", image);
  await sendCapture("", "id", "envelope", image, { cameraKind: "virtual" });
  const [without, withConsent] = fetchMock.mock.calls.map(([, init]) => init!.body as FormData);
  expect([...without!.keys()]).toEqual(["envelope", "image"]);
  expect([...withConsent!.keys()]).toEqual(["envelope", "image", "measurement"]);
  expect(withConsent!.get("measurement")).toBe('{"cameraKind":"virtual"}');
});

it("returns the deletion code when there is one", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ ...VALID, deletionCode: "abc" }));
  expect(await sendCapture("", "id", "envelope", image)).toEqual({ ...VALID, deletionCode: "abc" });
  fetchMock.mockResolvedValueOnce(Response.json({ ...VALID, deletionCode: 1 }));
  await expect(sendCapture("", "id", "envelope", image)).rejects.toMatchObject({ code: "SERVER_ERROR" });
});

it("tells whether a measurement was deleted", async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await deleteMeasurement("abc", { baseUrl: "https://example.test/" })).toBe(true);
  expect(fetchMock).toHaveBeenLastCalledWith(
    "https://example.test/v1/measurements/delete",
    expect.objectContaining({ method: "POST", body: '{"code":"abc"}' }),
  );
  fetchMock.mockResolvedValueOnce(Response.json({ error: "MEASUREMENT_NOT_FOUND" }, { status: 404 }));
  expect(await deleteMeasurement("abc")).toBe(false);
  fetchMock.mockResolvedValueOnce(Response.json({ error: "INTERNAL" }, { status: 500 }));
  await expect(deleteMeasurement("abc")).rejects.toMatchObject({ code: "SERVER_ERROR" });
});
