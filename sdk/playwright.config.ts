import { defineConfig } from "@playwright/test";

declare const process: { env: Record<string, string | undefined> };

const SERVER = "127.0.0.1:18081";
const PAGE = "http://127.0.0.1:18082";

function testDatabaseUrl(): string {
  const value = process.env.TEST_DATABASE_URL;
  if (!value) {
    throw new Error("TEST_DATABASE_URL is not set; the browser tests need the lacre_test database");
  }
  const url = new URL(value);
  // pgx lets query parameters replace the database in the path.
  if (!url.pathname.endsWith("_test") || url.searchParams.has("dbname") || url.searchParams.has("database")) {
    throw new Error("TEST_DATABASE_URL must name a database ending in _test in its path");
  }
  return value;
}

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: 3,
  reporter: "list",
  use: {
    baseURL: PAGE,
    // The default headless shell has no camera permission support.
    channel: "chromium",
    permissions: ["camera"],
    launchOptions: {
      args: [
        "--use-fake-device-for-media-stream",
        // Reaches the test page through an origin that is not secure.
        "--host-resolver-rules=MAP insecure.test 127.0.0.1",
      ],
    },
  },
  webServer: [
    {
      command: "go run ./cmd/lacre",
      cwd: "../server",
      env: { DATABASE_URL: testDatabaseUrl(), ADDR: SERVER },
      url: `http://${SERVER}/healthz`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: "vite --config e2e/vite.config.ts",
      url: PAGE,
      reuseExistingServer: false,
    },
  ],
});
