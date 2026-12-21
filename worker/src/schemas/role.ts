import { z } from "@hono/zod-openapi";
import { MAX_ROLE_PERMISSIONS } from "../domain/permissions";
import { PaginationQuerySchema, TotalSchema } from "./pagination";

const Name = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(
    /^[a-z0-9][a-z0-9._-]*$/,
    "Use lowercase letters, numbers, dots, hyphens and underscores, starting with a letter or number.",
  )
  .openapi({
    example: "hr",
    description: "Unique within the realm and immutable, because applications' rules refer to it.",
  });
const Description = z.string().trim().max(200).openapi({ example: "People operations" });

export const RoleSchema = z
  .object({
    id: z.uuid(),
    realmId: z.uuid(),
    name: Name,
    description: Description.nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi("Role");

// There is no realmId in the inputs: the realm always comes from the URL.
export const CreateRoleSchema = z
  .object({ name: Name, description: Description.optional() })
  .strict()
  .openapi("CreateRole");

// The name is fixed at creation.
export const UpdateRoleSchema = z
  .object({ description: Description.nullable() })
  .partial()
  .strict()
  .openapi("UpdateRole");

export const RoleListSchema = z.object({ roles: z.array(RoleSchema), total: TotalSchema }).openapi("RoleList");

/** The people who hold a role, as user ids (look a person up with the users API). */
export const RoleMembersSchema = z.object({ userIds: z.array(z.uuid()), total: TotalSchema }).openapi("RoleMembers");

/** A list of roles that is not paged: a person or an application has a handful. */
export const RoleSetSchema = z.object({ roles: z.array(RoleSchema) }).openapi("RoleSet");

export const SetRolesSchema = z
  .object({ roleIds: z.array(z.uuid()).max(50) })
  .strict()
  .openapi("SetRoles", {
    description: "The complete list. Roles not listed are removed.",
  });

export const RoleListQuerySchema = PaginationQuerySchema;
export const RoleMembersQuerySchema = PaginationQuerySchema;

export type Role = z.infer<typeof RoleSchema>;
export type CreateRole = z.infer<typeof CreateRoleSchema>;
export type UpdateRole = z.infer<typeof UpdateRoleSchema>;
export type RoleListFilter = { limit: number; offset: number };

const PermissionName = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(
    /^(\*|[a-z0-9][a-z0-9._:*/-]*)$/,
    "Use lowercase letters, numbers and . _ : * / -, starting with a letter or number, or just * for everything.",
  )
  .openapi({
    example: "com.example.inspections.read-inspections:all",
    description:
      "Defined and checked by a service; Authflared never interprets it. A trailing `.*` or `:*` is a prefix wildcard, and `*` alone grants everything.",
  });

export const RolePermissionsSchema = z
  .object({ permissions: z.array(PermissionName).max(MAX_ROLE_PERMISSIONS) })
  .openapi("RolePermissions");

export const SetPermissionsSchema = z
  .object({ permissions: z.array(PermissionName).max(MAX_ROLE_PERMISSIONS) })
  .strict()
  .openapi("SetPermissions", { description: "The complete list. Permissions not listed are removed." });
