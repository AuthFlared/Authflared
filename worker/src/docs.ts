import type { OpenAPIHono } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import type { AppEnv } from "./app";
import { OPENAPI_PATH } from "./openapi";

export const DOCS_PATH = "/api/docs";

// Pinned so the docs page cannot change underneath us. Bump deliberately.
const SCALAR_CDN = "https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.73.1";

export function registerDocs(app: OpenAPIHono<AppEnv>) {
  // Interactive API reference, rendered from the published document so it always matches the code.
  app.get(
    DOCS_PATH,
    Scalar({
      url: OPENAPI_PATH,
      pageTitle: "AuthFlared API reference",
      cdn: SCALAR_CDN,
      // Self-hosted identity provider: no telemetry and none of Scalar's cloud upsell widgets.
      telemetry: false,
      showDeveloperTools: "never",
      mcp: { disabled: true },
      agent: { disabled: true },
    }),
  );
}
