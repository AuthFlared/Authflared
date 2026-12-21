import { createRoute, z } from "@hono/zod-openapi";
import { notFoundResponse } from "../schemas/error";
import { SessionListQuerySchema, SessionListSchema } from "../schemas/session";
import { adminResponses, json, realmParam, realmParams } from "./common";

// The OpenAPI contract for single sign-on sessions. Handlers live in routes/sessions.ts.
const tags = ["Sessions"];
const base = "/api/realms/{realm}/sessions";
const sessionParams = z.object({
  realm: realmParam,
  id: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .openapi({ param: { name: "id", in: "path" } }),
});

export const listSessionsRoute = createRoute({
  method: "get",
  path: base,
  operationId: "listSessions",
  tags,
  summary: "List signed-in sessions",
  description: "Sessions that have not expired or gone idle, most recent sign-in first.",
  request: { params: realmParams, query: SessionListQuerySchema },
  responses: {
    ...adminResponses,
    200: { description: "Active sessions.", ...json(SessionListSchema) },
    404: notFoundResponse,
  },
});

export const revokeSessionRoute = createRoute({
  method: "delete",
  path: `${base}/{id}`,
  operationId: "revokeSession",
  tags,
  summary: "End a session",
  description:
    "The person must sign in again the next time an application sends them to the authorize endpoint. Tokens already issued stay valid until they expire.",
  request: { params: sessionParams },
  responses: {
    ...adminResponses,
    204: { description: "The session is over." },
    404: notFoundResponse,
  },
});
