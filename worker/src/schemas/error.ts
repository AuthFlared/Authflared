import { z } from "@hono/zod-openapi";

export const ErrorSchema = z
  .object({
    error: z.object({
      code: z.string().openapi({ example: "realm_not_found" }),
      message: z.string(),
      issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    }),
  })
  .openapi("Error");

const body = (description: string) => ({ description, content: { "application/json": { schema: ErrorSchema } } });

export const notFoundResponse = body("The resource does not exist.");
export const conflictResponse = body("The resource already exists.");
export const validationResponse = body("The request body, parameters, or resulting state is invalid.");
export const unavailableResponse = body("The server is not configured to do this.");
export const forbiddenResponse = body("The caller is authenticated but not allowed to do this.");
