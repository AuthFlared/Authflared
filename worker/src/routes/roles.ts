import { createApp } from "../app";
import {
  assignUserRoleRoute,
  createRoleRoute,
  deleteRoleRoute,
  getClientRolesRoute,
  getClientServiceRolesRoute,
  getRolePermissionsRoute,
  getRoleRoute,
  getUserRolesRoute,
  listRoleMembersRoute,
  listRolesRoute,
  removeUserRoleRoute,
  setClientRolesRoute,
  setClientServiceRolesRoute,
  setRolePermissionsRoute,
  updateRoleRoute,
} from "../contract/roles";
import { validationError } from "../lib/errors";
import {
  RoleExistsError,
  RoleInUseError,
  UnknownRoleError,
  type Application,
  type RoleRepository,
} from "../repositories/roles";
import type { Role } from "../schemas/role";

// Every handler here reads repositories bound to the realm in the URL by withRealmScope. The OpenAPI contract is in
// contract/roles.ts.
const missing = (code: string, what: string, id: string) => ({
  error: { code, message: `${what} "${id}" does not exist in this realm.` },
});
const roleNotFound = (id: string) => missing("role_not_found" as const, "Role", id);
const userNotFound = (id: string) => missing("user_not_found" as const, "User", id);

/** Replaces an application's required roles, then reads them back. Null when a listed id is not a role of this realm. */
async function replaceRequired(roles: RoleRepository, app: Application, roleIds: string[]): Promise<Role[] | null> {
  try {
    await roles.setRequired(app, roleIds);
  } catch (error) {
    if (error instanceof UnknownRoleError) return null;
    throw error;
  }
  return roles.requiredBy(app);
}
const unknownRoles = () => validationError([{ path: "roleIds", message: "Every id must be a role of this realm." }]);

export const roleRoutes = createApp()
  .openapi(listRolesRoute, async (c) => c.json(await c.var.repositories.roles.list(c.req.valid("query")), 200))
  .openapi(createRoleRoute, async (c) => {
    try {
      return c.json(await c.var.repositories.roles.create(c.req.valid("json")), 201);
    } catch (error) {
      if (error instanceof RoleExistsError)
        return c.json(
          {
            error: {
              code: "role_exists" as const,
              message: `A role named "${error.message}" already exists in this realm.`,
            },
          },
          409,
        );
      throw error;
    }
  })
  .openapi(getRoleRoute, async (c) => {
    const { id } = c.req.valid("param");
    const role = await c.var.repositories.roles.get(id);
    return role ? c.json(role, 200) : c.json(roleNotFound(id), 404);
  })
  .openapi(updateRoleRoute, async (c) => {
    const { id } = c.req.valid("param");
    const role = await c.var.repositories.roles.update(id, c.req.valid("json"));
    return role ? c.json(role, 200) : c.json(roleNotFound(id), 404);
  })
  .openapi(deleteRoleRoute, async (c) => {
    const { id } = c.req.valid("param");
    try {
      return (await c.var.repositories.roles.delete(id)) ? c.body(null, 204) : c.json(roleNotFound(id), 404);
    } catch (error) {
      if (error instanceof RoleInUseError)
        return c.json(
          {
            error: {
              code: "role_in_use" as const,
              message:
                "An application still requires this role. Change that application's roles first; deleting it now would open the application to everyone.",
            },
          },
          409,
        );
      throw error;
    }
  })
  .openapi(listRoleMembersRoute, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await c.var.repositories.roles.get(id))) return c.json(roleNotFound(id), 404);
    return c.json(await c.var.repositories.roles.members(id, c.req.valid("query")), 200);
  })
  .openapi(getUserRolesRoute, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await c.var.repositories.users.get(id))) return c.json(userNotFound(id), 404);
    return c.json({ roles: await c.var.repositories.roles.rolesOfUser(id) }, 200);
  })
  .openapi(assignUserRoleRoute, async (c) => {
    const { id, roleId } = c.req.valid("param");
    if (!(await c.var.repositories.users.get(id))) return c.json(userNotFound(id), 404);
    if (!(await c.var.repositories.roles.get(roleId))) return c.json(roleNotFound(roleId), 404);
    await c.var.repositories.roles.assign(id, roleId);
    return c.body(null, 204);
  })
  .openapi(removeUserRoleRoute, async (c) => {
    const { id, roleId } = c.req.valid("param");
    if (!(await c.var.repositories.users.get(id))) return c.json(userNotFound(id), 404);
    if (!(await c.var.repositories.roles.get(roleId))) return c.json(roleNotFound(roleId), 404);
    await c.var.repositories.roles.unassign(id, roleId);
    return c.body(null, 204);
  })
  .openapi(getClientRolesRoute, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await c.var.repositories.clients.get(id)))
      return c.json(missing("client_not_found" as const, "Client", id), 404);
    return c.json({ roles: await c.var.repositories.roles.requiredBy({ clientRef: id }) }, 200);
  })
  .openapi(setClientRolesRoute, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await c.var.repositories.clients.get(id)))
      return c.json(missing("client_not_found" as const, "Client", id), 404);
    const roles = await replaceRequired(c.var.repositories.roles, { clientRef: id }, c.req.valid("json").roleIds);
    return roles ? c.json({ roles }, 200) : c.json(unknownRoles(), 422);
  })
  .openapi(getClientServiceRolesRoute, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await c.var.repositories.clients.get(id)))
      return c.json(missing("client_not_found" as const, "Client", id), 404);
    return c.json({ roles: await c.var.repositories.roles.rolesOfClient(id) }, 200);
  })
  .openapi(setClientServiceRolesRoute, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await c.var.repositories.clients.get(id)))
      return c.json(missing("client_not_found" as const, "Client", id), 404);
    try {
      await c.var.repositories.roles.setClientRoles(id, c.req.valid("json").roleIds);
    } catch (error) {
      if (error instanceof UnknownRoleError) return c.json(unknownRoles(), 422);
      throw error;
    }
    return c.json({ roles: await c.var.repositories.roles.rolesOfClient(id) }, 200);
  })
  .openapi(getRolePermissionsRoute, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await c.var.repositories.roles.get(id))) return c.json(roleNotFound(id), 404);
    return c.json({ permissions: await c.var.repositories.roles.permissionsOfRole(id) }, 200);
  })
  .openapi(setRolePermissionsRoute, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await c.var.repositories.roles.get(id))) return c.json(roleNotFound(id), 404);
    await c.var.repositories.roles.setPermissions(id, c.req.valid("json").permissions);
    return c.json({ permissions: await c.var.repositories.roles.permissionsOfRole(id) }, 200);
  });
