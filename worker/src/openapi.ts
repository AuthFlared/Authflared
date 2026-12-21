import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "./app";

export const OPENAPI_PATH = "/api/openapi.json";

/** Publishes the OpenAPI document that `registerRoutes` built up. Call after every route is mounted. */
export function registerOpenApi(app: OpenAPIHono<AppEnv>) {
  // The published contract. The admin UI generates its typed client from this document.
  app.openAPIRegistry.registerComponent("securitySchemes", "bearer", {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
    description:
      "An access token issued by the `master` realm to the `admin-console` client. Sign in to the admin console to get one.",
  });

  app.doc31(OPENAPI_PATH, {
    openapi: "3.1.0",
    // Admin-only by default. The public paths opt out in their own route definitions.
    security: [{ bearer: [] }],
    info: {
      title: "Authflared API",
      version: "0.0.0",
      description: "Admin and discovery API for Authflared, a serverless identity provider on Cloudflare Workers.",
    },
    tags: [
      { name: "System", description: "Service status." },
      {
        name: "Clients",
        description:
          "Applications that sign users in with OAuth 2.0 or OpenID Connect. Every client belongs to exactly one realm.",
      },
      { name: "Users", description: "People who sign in to a realm. Every user belongs to exactly one realm." },
      { name: "Audit log", description: "Who signed in, what changed, and from where, per realm." },
      { name: "Realms", description: "Isolated tenants, each with its own users, clients, keys, and sign-in policy." },
      { name: "OpenID Connect", description: "Discovery metadata for relying parties." },
    ],
  });
}
