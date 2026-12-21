import { createRoute, z } from "@hono/zod-openapi";
import { json } from "./common";

const HealthSchema = z
  .object({
    status: z.literal("ok").openapi({ description: "Always `ok` when the Worker is serving requests." }),
    environment: z.string().openapi({ example: "production", description: "Value of the ENVIRONMENT variable." }),
  })
  .openapi("Health");

export const getHealthRoute = createRoute({
  method: "get",
  path: "/",
  operationId: "getHealth",
  tags: ["System"],
  summary: "Health check",
  security: [],
  responses: {
    200: { description: "The API is up.", ...json(HealthSchema) },
  },
});
