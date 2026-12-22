import { defineConfig } from "vite";

export default defineConfig({
  root: "e2e",
  // Bundled up front: finding it later would reload the page during a test.
  optimizeDeps: { include: ["jose"] },
  server: {
    host: "127.0.0.1",
    port: 18082,
    strictPort: true,
    allowedHosts: ["insecure.test"],
    proxy: { "/v1": "http://127.0.0.1:18081" },
  },
});
