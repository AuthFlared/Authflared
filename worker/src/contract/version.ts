import { createRoute, z } from "@hono/zod-openapi";
import { json, unauthorizedResponse } from "./common";

const VersionSchema = z
  .object({
    version: z.string().openapi({ example: "0.1.0", description: "The version this server is running." }),
    latest: z.string().nullable().openapi({
      example: "0.1.1",
      description: "The newest release. Null when the check is turned off or could not be made.",
    }),
    updateAvailable: z.boolean(),
    securityUpdate: z.boolean().openapi({
      description: "Whether a release after the running version, not necessarily the newest, fixed a security problem.",
    }),
    releaseUrl: z.url().nullable().openapi({ description: "What changed in the newest release." }),
  })
  .openapi("Version");

export const getVersionRoute = createRoute({
  method: "get",
  path: "/",
  operationId: "getVersion",
  tags: ["System"],
  summary: "Get the running version and whether there is a newer one",
  responses: {
    200: { description: "The version.", ...json(VersionSchema) },
    401: unauthorizedResponse,
  },
});
