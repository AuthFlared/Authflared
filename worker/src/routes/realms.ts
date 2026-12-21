import { createApp } from "../app";
import {
  createRealmRoute,
  deleteRealmRoute,
  getRealmRoute,
  listRealmsRoute,
  updateRealmRoute,
} from "../contract/realms";
import { MASTER_REALM } from "../domain/admin";
import { validationError } from "../lib/errors";
import { RealmExistsError } from "../repositories/realms";

const notFound = (name: string) => ({
  error: { code: "realm_not_found" as const, message: `Realm "${name}" does not exist.` },
});
const masterProtected = (action: string) => ({
  error: {
    code: "realm_protected" as const,
    message: `The "${MASTER_REALM}" realm signs administrators in to Authflared and cannot be ${action}.`,
  },
});

export const realmRoutes = createApp()
  .openapi(listRealmsRoute, async (c) => c.json(await c.var.repositories.realms.list(c.req.valid("query")), 200))
  .openapi(createRealmRoute, async (c) => {
    try {
      return c.json(await c.var.repositories.realms.create(c.req.valid("json")), 201);
    } catch (error) {
      if (error instanceof RealmExistsError) {
        return c.json(
          { error: { code: "realm_exists", message: `A realm named "${error.message}" already exists.` } },
          409,
        );
      }
      throw error;
    }
  })
  .openapi(getRealmRoute, async (c) => {
    const { name } = c.req.valid("param");
    const realm = await c.var.repositories.realms.getByName(name);
    return realm ? c.json(realm, 200) : c.json(notFound(name), 404);
  })
  .openapi(updateRealmRoute, async (c) => {
    const { name } = c.req.valid("param");
    const patch = c.req.valid("json");
    const current = await c.var.repositories.realms.getByName(name);
    if (!current) return c.json(notFound(name), 404);
    if (name === MASTER_REALM && (patch.status === "disabled" || patch.requireMfa))
      return c.json(masterProtected("disabled or set to require MFA"), 409);
    const idle = patch.sessionIdleTimeout ?? current.sessionIdleTimeout;
    const max = patch.sessionMaxLifetime ?? current.sessionMaxLifetime;
    if (idle > max)
      return c.json(
        validationError([
          {
            path: "sessionIdleTimeout",
            message: "The idle timeout cannot be longer than the maximum session lifetime.",
          },
        ]),
        422,
      );
    const updated = await c.var.repositories.realms.update(name, patch);
    return updated ? c.json(updated, 200) : c.json(notFound(name), 404);
  })
  .openapi(deleteRealmRoute, async (c) => {
    const { name } = c.req.valid("param");
    if (name === MASTER_REALM) return c.json(masterProtected("deleted"), 409);
    return (await c.var.repositories.realms.delete(name)) ? c.body(null, 204) : c.json(notFound(name), 404);
  });
