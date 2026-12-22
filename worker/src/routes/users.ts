import type { Context } from "hono";
import { createApp, type AppEnv } from "../app";
import {
  createUserRoute,
  deleteUserRoute,
  getUserRoute,
  getUserSummaryRoute,
  listUsersRoute,
  resetUserMfaRoute,
  setUserPasswordRoute,
  updateUserRoute,
} from "../contract/users";
import { MASTER_REALM } from "../domain/admin";
import { validationError } from "../lib/errors";
import { hashPassword } from "../lib/password";
import { UserExistsError } from "../repositories/users";

// Every handler here reads c.var.repositories.users, which withRealmScope bound to the realm in the URL. Nothing in this
// file talks to the database or takes a realm id from the request body. The OpenAPI contract is in contract/users.ts.
const userNotFound = (id: string) => ({
  error: { code: "user_not_found" as const, message: `User "${id}" does not exist in this realm.` },
});
const lastAdmin = () => ({
  error: {
    code: "last_admin" as const,
    message: "This is the only active administrator. Create or enable another one first.",
  },
});
const exists = (email: string) => ({
  error: { code: "user_exists" as const, message: `A user with the email "${email}" already exists in this realm.` },
});

/** Whether changing this user would leave the master realm with no active administrator, locking everyone out. */
async function removesLastAdmin(c: Context<AppEnv>, id: string): Promise<boolean> {
  if (c.var.realm.name !== MASTER_REALM) return false;
  const target = await c.var.repositories.users.get(id);
  return target?.status === "active" && (await c.var.repositories.users.summary()).active <= 1;
}

export const userRoutes = createApp()
  .openapi(listUsersRoute, async (c) => c.json(await c.var.repositories.users.list(c.req.valid("query")), 200))
  // Registered before /{id} so "summary" is never read as a user id.
  .openapi(getUserSummaryRoute, async (c) => c.json(await c.var.repositories.users.summary(), 200))
  .openapi(createUserRoute, async (c) => {
    try {
      return c.json(await c.var.repositories.users.create(c.req.valid("json")), 201);
    } catch (error) {
      if (error instanceof UserExistsError) return c.json(exists(error.message), 409);
      throw error;
    }
  })
  .openapi(getUserRoute, async (c) => {
    const { id } = c.req.valid("param");
    const user = await c.var.repositories.users.get(id);
    return user ? c.json(user, 200) : c.json(userNotFound(id), 404);
  })
  .openapi(updateUserRoute, async (c) => {
    const { id } = c.req.valid("param");
    const patch = c.req.valid("json");
    if (patch.status !== undefined && patch.status !== "active" && (await removesLastAdmin(c, id)))
      return c.json(lastAdmin(), 409);
    try {
      const user = await c.var.repositories.users.update(id, patch);
      // A user who is no longer active must not be signed back in by anything they already hold, now or if enabled again.
      if (user && patch.status !== undefined && patch.status !== "active") {
        await c.var.repositories.ssoSessions.deleteForUser(id);
        await c.var.repositories.refreshTokens.revokeAllForUser(id);
      }
      return user ? c.json(user, 200) : c.json(userNotFound(id), 404);
    } catch (error) {
      if (error instanceof UserExistsError) return c.json(exists(error.message), 409);
      throw error;
    }
  })
  .openapi(resetUserMfaRoute, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await c.var.repositories.users.get(id))) return c.json(userNotFound(id), 404);
    // Remove the secret and the recovery codes first: the flag is only a mirror, and the factor is what a sign-in checks.
    await c.var.repositories.mfa.remove(id);
    await c.var.repositories.mfaRecovery.removeAll(id);
    const user = await c.var.repositories.users.resetMfa(id);
    // Sessions that went through the old second factor no longer prove what they did.
    await c.var.repositories.ssoSessions.deleteForUser(id);
    return user ? c.json(user, 200) : c.json(userNotFound(id), 404);
  })
  .openapi(setUserPasswordRoute, async (c) => {
    const { id } = c.req.valid("param");
    const { password } = c.req.valid("json");
    const minimum = c.var.realm.passwordMinLength;
    if (password.length < minimum)
      return c.json(validationError([{ path: "password", message: `Use at least ${minimum} characters.` }]), 422);
    if (!(await c.var.repositories.users.setPassword(id, await hashPassword(password))))
      return c.json(userNotFound(id), 404);
    // A new password ends the person's other sign-ins: their sessions and refresh tokens are no longer trusted.
    await c.var.repositories.ssoSessions.deleteForUser(id);
    await c.var.repositories.refreshTokens.revokeAllForUser(id);
    return c.body(null, 204);
  })
  .openapi(deleteUserRoute, async (c) => {
    const { id } = c.req.valid("param");
    if (await removesLastAdmin(c, id)) return c.json(lastAdmin(), 409);
    return (await c.var.repositories.users.delete(id)) ? c.body(null, 204) : c.json(userNotFound(id), 404);
  });
