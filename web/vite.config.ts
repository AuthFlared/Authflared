import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const worker = "http://localhost:8787";

// Hosted sign-in (/realms, /oauth) compares a form post's Origin with the address the Worker was reached at, as a CSRF
// check. Vite's string shorthand ("/path": url) sets changeOrigin and rewrites Host to :8787, which then never matches the
// browser's Origin. The object form keeps the browser's Host, so sign-in works and the issuer is the address you use.
const keepHost = { target: worker, changeOrigin: false };

export default defineConfig({
  plugins: [react()],
  resolve: {
    // `@/…` means `web/src/…`. Keep in sync with `paths` in tsconfig.json.
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    // In `npm run dev:web`, forward backend routes to `wrangler dev`.
    proxy: {
      "/api": worker,
      "/realms": keepHost,
      "/oauth": keepHost,
      "/.well-known": keepHost,
    },
  },
});
