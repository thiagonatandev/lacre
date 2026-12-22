import { defineConfig } from "vite";

export default defineConfig({
  build: {
    target: "es2022",
    // The page's CSP allows neither inline scripts nor data: URLs.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    rolldownOptions: { input: ["index.html", "privacidade.html"] },
  },
});
