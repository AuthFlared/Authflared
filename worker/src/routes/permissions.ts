import { z } from "@hono/zod-openapi";
import { Hono } from "hono";
import type { AppEnv } from "../app";
import { requireService } from "../middleware/require-service";

// What a set of roles, or one person, may do. Access tokens carry role names only; a service that needs to know what they grant asks
// here, every time (it may cache for a short while), so a change to a role takes effect without waiting for tokens to be reissued.
//   POST /realms/{realm}/permissions/resolve   a service client of THIS realm holding permissions:read sends
//     { roles: [...] }   names that are not roles of this realm add nothing
//     { user: "<sub>" }  that person's current roles; 404 unless they are an active user of this realm
// Plain Hono, like the other machine endpoints.

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };
export const MAX_RESOLVE_ROLES = 50;

const RoleNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9._-]*$/);
const Body = z.union([
  z.object({ roles: z.array(RoleNameSchema).max(MAX_RESOLVE_ROLES) }).strict(),
  z.object({ user: z.string().trim().min(1).max(128) }).strict(),
]);

export const permissionRoutes = new Hono<AppEnv>();

permissionRoutes.post("/realms/:realm/permissions/resolve", requireService("permissions:read"), async (c) => {
  const bad = (message: string) => c.json({ error: "invalid_request", error_description: message }, 400, NO_STORE);
  let body: z.infer<typeof Body>;
  try {
    const parsed = Body.safeParse(await c.req.json());
    if (!parsed.success)
      return bad(`Send { "roles": [...] } with at most ${MAX_RESOLVE_ROLES} valid role names, or { "user": "<id>" }.`);
    body = parsed.data;
  } catch {
    return bad("The request body must be JSON.");
  }
  const { repositories } = c.var;
  if ("user" in body) {
    // Same answer for "no such person" and "not active", so the endpoint cannot be used to learn who is disabled.
    const user = await repositories.users.get(body.user);
    if (!user || user.status !== "active")
      return c.json(
        { error: "not_found", error_description: "No active user with that id in this realm." },
        404,
        NO_STORE,
      );
    const roles = (await repositories.roles.rolesOfUser(user.id)).map((role) => role.name).sort();
    return c.json(
      { user: user.id, roles, permissions: await repositories.roles.permissionsOfRoleNames(roles) },
      200,
      NO_STORE,
    );
  }
  const roles = [...new Set(body.roles)].sort();
  return c.json({ roles, permissions: await repositories.roles.permissionsOfRoleNames(roles) }, 200, NO_STORE);
});
