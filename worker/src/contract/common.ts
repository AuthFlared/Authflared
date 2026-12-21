import { z } from "@hono/zod-openapi";
import { RealmNameSchema } from "../schemas/realm";
import { ErrorSchema, validationResponse } from "../schemas/error";

/** Wraps a schema as a JSON request or response body. */
export const json = <T extends z.ZodType>(schema: T) => ({ content: { "application/json": { schema } } });

/** The `{realm}` path parameter of every realm-scoped route. */
export const realmParam = RealmNameSchema.openapi({ param: { name: "realm", in: "path" } });
export const realmParams = z.object({ realm: realmParam });

/** `{realm}` plus the `{id}` of one resource in it. */
export const resourceParams = z.object({
  realm: realmParam,
  id: z.uuid().openapi({ param: { name: "id", in: "path" } }),
});

export const unauthorizedResponse = {
  description: "The access token is missing, invalid, or expired.",
  ...json(ErrorSchema),
};

/**
 * Responses every admin route can give, whatever else it documents: the token check runs before the handler (401), and
 * request validation runs before it too (422). Spread into each route's `responses`.
 */
export const adminResponses = { 401: unauthorizedResponse, 422: validationResponse } as const;
