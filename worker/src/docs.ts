import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "./app";
import { randomToken } from "./lib/secret";
import { OPENAPI_PATH } from "./openapi";
import { html, raw } from "./views/html";

export const DOCS_PATH = "/api/docs";

// The page runs this script on the origin that holds sign-in sessions, so it is pinned by content, not only by version: the
// browser refuses to run a file whose hash differs. To update, change the version and recompute the hash from the npm package:
//   openssl dgst -sha384 -binary dist/browser/standalone.js | base64
const SCALAR_URL = "https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.73.1/dist/browser/standalone.js";
const SCALAR_INTEGRITY = "sha384-kYDGzV91Jnn3TbHINV3nt54riK2uMJDfN5Al8dAkz4FssELTBWbD8rgw32sTKfOi";

const SCALAR_OPTIONS = {
  url: OPENAPI_PATH,
  // Self-hosted identity provider: no telemetry, third-party fonts or Scalar cloud widgets.
  telemetry: false,
  withDefaultFonts: false,
  showDeveloperTools: "never",
  hideClientButton: true,
  mcp: { disabled: true },
  agent: { disabled: true },
};

const contentSecurityPolicy = (nonce: string) =>
  [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'", // Scalar adds its styles at run time
    "img-src 'self' data:",
    "font-src data:",
    "connect-src 'self'", // the OpenAPI document, and requests the reader tries out
    "form-action 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; ");

/** Serves the interactive API reference, rendered from the published document so it always matches the code. */
export function registerDocs(app: OpenAPIHono<AppEnv>) {
  app.get(DOCS_PATH, (c) => {
    const nonce = randomToken(16);
    const page = html`<!doctype html>
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>Authflared API reference</title>
        </head>
        <body>
          <div id="app"></div>
          <script nonce="${nonce}" src="${SCALAR_URL}" integrity="${SCALAR_INTEGRITY}" crossorigin="anonymous"></script>
          <script nonce="${nonce}">
            Scalar.createApiReference("#app", ${raw(JSON.stringify(SCALAR_OPTIONS))});
          </script>
        </body>
      </html>`;
    return c.html(page.value, 200, {
      "Content-Security-Policy": contentSecurityPolicy(nonce),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "same-origin",
    });
  });
}
