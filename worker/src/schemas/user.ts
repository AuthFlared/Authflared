import { z } from "@hono/zod-openapi";
import { PaginationQuerySchema, TotalSchema } from "./pagination";

const Status = z.enum(["active", "invited", "disabled"]);
const Email = z
  .email()
  .max(254)
  .transform((value) => value.trim().toLowerCase())
  .openapi({ example: "mia.chen@acme.co", description: "Stored lowercase; unique within the realm." });
const DisplayName = z.string().trim().min(1).max(100).openapi({ example: "Mia Chen" });
const Attributes = z.record(z.string(), z.unknown()).openapi({
  description:
    "Custom profile attributes. Ones with a standard OpenID Connect name (`given_name`, `picture`, `locale`, `phone_number`, `address` and so on) are given to applications that are granted the `profile`, `phone` or `address` scope.",
});

export const UserSchema = z
  .object({
    id: z.uuid(),
    realmId: z.uuid().openapi({ description: "The realm this user belongs to." }),
    email: z.string(),
    emailVerified: z.boolean(),
    displayName: z.string(),
    status: Status,
    mfaEnrolled: z.boolean(),
    hasPassword: z
      .boolean()
      .openapi({ description: "Whether the user can sign in with a password. The password itself is never returned." }),
    lastActiveAt: z.iso.datetime().nullable(),
    attributes: Attributes,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi("User");

// There is deliberately no realmId in the inputs: the realm always comes from the URL.
export const CreateUserSchema = z
  .object({
    email: Email,
    displayName: DisplayName.optional().openapi({ description: "Defaults to the part of the email before the @." }),
    status: Status.optional().openapi({ description: "Defaults to `invited`." }),
    emailVerified: z.boolean().optional(),
    attributes: Attributes.optional(),
  })
  .strict()
  .openapi("CreateUser");

export const UpdateUserSchema = z
  .object({
    email: Email,
    displayName: DisplayName,
    status: Status,
    emailVerified: z.boolean(),
    attributes: Attributes,
  })
  .partial()
  .strict()
  .openapi("UpdateUser");

export const SetPasswordSchema = z
  .object({
    password: z.string().min(8).max(128).openapi({ description: "At least the realm's minimum password length." }),
  })
  .strict()
  .openapi("SetPassword");

export const UserListQuerySchema = PaginationQuerySchema.extend({
  search: z.string().trim().max(40).optional().openapi({ description: "Matches part of the email or display name." }),
  status: Status.optional(),
});

export const UserListSchema = z
  .object({
    users: z.array(UserSchema),
    total: TotalSchema,
  })
  .openapi("UserList");

export const UserSummarySchema = z
  .object({
    total: z.number().int(),
    active: z.number().int(),
    invited: z.number().int(),
    disabled: z.number().int(),
    mfaEnrolled: z.number().int(),
  })
  .openapi("UserSummary");

export type User = z.infer<typeof UserSchema>;
export type CreateUser = z.infer<typeof CreateUserSchema>;
export type UpdateUser = z.infer<typeof UpdateUserSchema>;
export type UserSummary = z.infer<typeof UserSummarySchema>;
export type UserListFilter = { search?: string; status?: User["status"]; limit: number; offset: number };
