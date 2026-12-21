import { OpenAPIHono } from "@hono/zod-openapi";
import { getHealthRoute } from "../contract/health";

export const HEALTH_PATH = "/api/health";

export const healthRoutes = new OpenAPIHono<{ Bindings: Env }>().openapi(getHealthRoute, (c) =>
  c.json({ status: "ok" as const, environment: c.env.ENVIRONMENT }, 200),
);
