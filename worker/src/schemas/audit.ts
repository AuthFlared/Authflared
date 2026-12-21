import { z } from "@hono/zod-openapi";
import { PaginationQuerySchema, TotalSchema } from "./pagination";

const Category = z.enum(["authentication", "admin"]);
const Outcome = z.enum(["success", "failure"]);

export const AuditEventSchema = z
  .object({
    id: z.uuid(),
    occurredAt: z.iso.datetime(),
    category: Category.openapi({
      description: "`authentication` for sign-ins and token activity, `admin` for changes made through the admin API.",
    }),
    type: z.string().openapi({
      example: "login",
      description:
        "What happened: `login`, `token`, `refresh`, `logout`, `authorize`, `admin_access`, or `<thing>.<action>` such as `user.create`.",
    }),
    outcome: Outcome,
    reason: z
      .string()
      .nullable()
      .openapi({ example: "wrong_password", description: "Why it failed. Null for successes." }),
    actorId: z
      .string()
      .nullable()
      .openapi({ description: "The user who signed in, or the administrator who made the change." }),
    actorEmail: z.string().nullable().openapi({
      description: "For a failed sign-in this is the email that was typed, whether or not it belongs to a user.",
    }),
    clientId: z.string().nullable().openapi({ description: "The OAuth client's public id." }),
    targetType: z.string().nullable().openapi({ example: "user" }),
    targetId: z.string().nullable(),
    targetLabel: z
      .string()
      .nullable()
      .openapi({ description: "A readable name for the target, such as a user's email." }),
    ip: z.string().nullable().openapi({ example: "203.0.113.7" }),
    country: z
      .string()
      .nullable()
      .openapi({ example: "IN", description: "Two-letter country code from Cloudflare, when known." }),
    userAgent: z.string().nullable(),
    details: z
      .record(z.string(), z.unknown())
      .openapi({ description: "Short extra facts, for example the fields an update changed. Never secrets." }),
  })
  .openapi("AuditEvent");

export const AuditEventListSchema = z
  .object({ events: z.array(AuditEventSchema), total: TotalSchema })
  .openapi("AuditEventList");

export const AuditEventListQuerySchema = PaginationQuerySchema.extend({
  category: Category.optional(),
  outcome: Outcome.optional(),
  type: z.string().trim().max(64).optional().openapi({ description: "Exact event type, e.g. `login`." }),
  search: z
    .string()
    .trim()
    .max(80)
    .optional()
    .openapi({ description: "Matches the actor, client, target, IP address, event type or reason." }),
});

export const AuditSummarySchema = z
  .object({
    total: z.number().int(),
    succeeded: z.number().int(),
    failed: z.number().int(),
    uniqueIps: z.number().int().openapi({ description: "Distinct IP addresses seen." }),
  })
  .openapi("AuditSummary");

export type AuditEvent = z.infer<typeof AuditEventSchema>;
export type AuditEventListFilter = z.infer<typeof AuditEventListQuerySchema>;
export type AuditSummary = z.infer<typeof AuditSummarySchema>;

/** What a caller supplies. The repository adds the id, the realm and the time. */
export type NewAuditEvent = {
  category: AuditEvent["category"];
  type: string;
  outcome: AuditEvent["outcome"];
  reason?: string | null;
  actorId?: string | null;
  actorEmail?: string | null;
  clientId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  targetLabel?: string | null;
  ip?: string | null;
  country?: string | null;
  userAgent?: string | null;
  details?: Record<string, unknown>;
};
