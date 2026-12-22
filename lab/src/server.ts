import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, openSync, writeFileSync } from "node:fs";

export const ROOT = `${import.meta.dirname}/../..`;

// Fixed on purpose: the lab only ever attacks the server it starts itself.
const ADDR = "127.0.0.1:18085";
export const ORIGIN = `http://${ADDR}`;

/** In the work directory. It has no client data, so it can be shown. */
export const SERVER_LOG = "server.log";

const START_TIMEOUT_MS = 10_000;

export function testDatabaseUrl(): string {
  const value = process.env.TEST_DATABASE_URL;
  if (!value) throw new Error("TEST_DATABASE_URL is not set; the lab needs the lacre_test database");
  const url = URL.parse(value);
  // pgx lets query parameters replace the database in the path.
  if (
    !url?.pathname.endsWith("_test") ||
    url.searchParams.has("dbname") ||
    url.searchParams.has("database")
  ) {
    throw new Error("TEST_DATABASE_URL must be a URL that names a database ending in _test in its path");
  }
  return value;
}

async function answers(): Promise<boolean> {
  try {
    return (await fetch(`${ORIGIN}/healthz`)).ok;
  } catch {
    return false;
  }
}

const running = (server: ChildProcess) => server.exitCode === null && server.signalCode === null;

/**
 * Builds and starts the real server, which also serves the built SDK to the
 * browser. Resolves to the function that stops it.
 */
export async function startServer(databaseUrl: string, workDir: string): Promise<() => Promise<void>> {
  const binary = `${workDir}/lacre`;
  execFileSync("go", ["build", "-o", binary, "./cmd/lacre"], { cwd: `${ROOT}/server`, encoding: "utf8" });
  const publicDir = `${workDir}/public`;
  mkdirSync(publicDir);
  copyFileSync(`${ROOT}/sdk/dist/lacre.js`, `${publicDir}/lacre.js`);
  writeFileSync(`${publicDir}/index.html`, "<!doctype html><title>LACRE lab</title><video></video>");

  if (await answers()) throw new Error(`another server is already running on ${ADDR}`);
  // The binary itself, not `go run`, so that the signal reaches the server.
  const server = spawn(binary, [], {
    env: { DATABASE_URL: databaseUrl, ADDR, STATIC_DIR: publicDir },
    stdio: ["ignore", "ignore", openSync(`${workDir}/${SERVER_LOG}`, "w")],
  });
  const exited = new Promise<void>((resolve) => server.once("exit", resolve).once("error", resolve));
  process.on("exit", () => server.kill("SIGKILL"));

  const stop = async () => {
    server.kill("SIGTERM");
    await exited;
  };
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!(await answers())) {
    if (!running(server) || Date.now() > deadline) {
      await stop();
      throw new Error("the server did not start");
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!running(server)) throw new Error(`another server is already running on ${ADDR}`);
  return stop;
}
