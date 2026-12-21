import { z } from "@hono/zod-openapi";
import { PaginationQuerySchema, TotalSchema } from "./pagination";

export const SessionSchema = z
  .object({
    id: z.string().regex(/^[0-9a-f]{64}$/),
    userId: z.uuid(),
    email: z.string(),
    displayName: z.string(),
    mfa: z.boolean().openapi({ description: "Whether a second factor was part of the sign-in." }),
    startedAt: z.iso.datetime().openapi({ description: "When the person proved who they are." }),
    lastSeenAt: z.iso.datetime(),
    expiresAt: z.iso.datetime().openapi({ description: "When the maximum lifetime ends the session, however active." }),
  })
  .openapi("Session");

export const SessionListSchema = z
  .object({ sessions: z.array(SessionSchema), total: TotalSchema })
  .openapi("SessionList");
export const SessionListQuerySchema = PaginationQuerySchema;

export type Session = z.infer<typeof SessionSchema>;
