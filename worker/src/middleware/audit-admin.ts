import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../app";
import { audit } from "../lib/audit";
import { MASTER_REALM } from "../domain/admin";
import { AuditEventRepository } from "../repositories/audit-events";
import { ClientRepository } from "../repositories/clients";
import { IdentityProviderRepository } from "../repositories/identity-providers";
import { RoleRepository } from "../repositories/roles";
import { UserRepository } from "../repositories/users";
import type { NewAuditEvent } from "../schemas/audit";

// Records every change made through the admin API, whether it worked or was refused: who (the signed-in administrator),
// what, to which thing, from where. It never reads or stores request bodies or secrets: for an update it keeps only the
// names of the fields that were sent, and from a response only the id and a readable name.

type Action = {
  type: string;
  target: "realm" | "user" | "client" | "role" | "identity_provider" | "signing_key";
  realm: string | null;
  id: string | null;
  scoped: boolean;
};

const R = "([^/]+)";
const ROUTES: {
  method: string;
  pattern: RegExp;
  type: string;
  target: Action["target"];
  realmAt?: number;
  idAt?: number;
}[] = [
  { method: "POST", pattern: /^\/api\/realms$/, type: "realm.create", target: "realm" },
  {
    method: "PATCH",
    pattern: new RegExp(`^/api/realms/${R}$`),
    type: "realm.update",
    target: "realm",
    realmAt: 1,
    idAt: 1,
  },
  {
    method: "DELETE",
    pattern: new RegExp(`^/api/realms/${R}$`),
    type: "realm.delete",
    target: "realm",
    realmAt: 1,
    idAt: 1,
  },
  {
    method: "POST",
    pattern: new RegExp(`^/api/realms/${R}/branding/images$`),
    type: "realm.upload_image",
    target: "realm",
    realmAt: 1,
    idAt: 1,
  },
  { method: "POST", pattern: new RegExp(`^/api/realms/${R}/users$`), type: "user.create", target: "user", realmAt: 1 },
  {
    method: "PATCH",
    pattern: new RegExp(`^/api/realms/${R}/users/${R}$`),
    type: "user.update",
    target: "user",
    realmAt: 1,
    idAt: 2,
  },
  {
    method: "DELETE",
    pattern: new RegExp(`^/api/realms/${R}/users/${R}$`),
    type: "user.delete",
    target: "user",
    realmAt: 1,
    idAt: 2,
  },
  {
    method: "POST",
    pattern: new RegExp(`^/api/realms/${R}/users/${R}/reset-mfa$`),
    type: "user.reset_mfa",
    target: "user",
    realmAt: 1,
    idAt: 2,
  },
  {
    method: "POST",
    pattern: new RegExp(`^/api/realms/${R}/users/${R}/password$`),
    type: "user.set_password",
    target: "user",
    realmAt: 1,
    idAt: 2,
  },
  {
    method: "POST",
    pattern: new RegExp(`^/api/realms/${R}/clients$`),
    type: "client.create",
    target: "client",
    realmAt: 1,
  },
  {
    method: "PATCH",
    pattern: new RegExp(`^/api/realms/${R}/clients/${R}$`),
    type: "client.update",
    target: "client",
    realmAt: 1,
    idAt: 2,
  },
  {
    method: "DELETE",
    pattern: new RegExp(`^/api/realms/${R}/clients/${R}$`),
    type: "client.delete",
    target: "client",
    realmAt: 1,
    idAt: 2,
  },
  { method: "POST", pattern: new RegExp(`^/api/realms/${R}/roles$`), type: "role.create", target: "role", realmAt: 1 },
  {
    method: "PATCH",
    pattern: new RegExp(`^/api/realms/${R}/roles/${R}$`),
    type: "role.update",
    target: "role",
    realmAt: 1,
    idAt: 2,
  },
  {
    method: "DELETE",
    pattern: new RegExp(`^/api/realms/${R}/roles/${R}$`),
    type: "role.delete",
    target: "role",
    realmAt: 1,
    idAt: 2,
  },
  {
    method: "POST",
    pattern: new RegExp(`^/api/realms/${R}/identity-providers$`),
    type: "identity_provider.create",
    target: "identity_provider",
    realmAt: 1,
  },
  {
    method: "PATCH",
    pattern: new RegExp(`^/api/realms/${R}/identity-providers/${R}$`),
    type: "identity_provider.update",
    target: "identity_provider",
    realmAt: 1,
    idAt: 2,
  },
  {
    method: "DELETE",
    pattern: new RegExp(`^/api/realms/${R}/identity-providers/${R}$`),
    type: "identity_provider.delete",
    target: "identity_provider",
    realmAt: 1,
    idAt: 2,
  },
  {
    method: "PUT",
    pattern: new RegExp(`^/api/realms/${R}/users/${R}/roles/${R}$`),
    type: "user.role_assign",
    target: "user",
    realmAt: 1,
    idAt: 2,
  },
  {
    method: "DELETE",
    pattern: new RegExp(`^/api/realms/${R}/users/${R}/roles/${R}$`),
    type: "user.role_remove",
    target: "user",
    realmAt: 1,
    idAt: 2,
  },
  {
    method: "PUT",
    pattern: new RegExp(`^/api/realms/${R}/clients/${R}/roles$`),
    type: "client.set_roles",
    target: "client",
    realmAt: 1,
    idAt: 2,
  },
  {
    method: "POST",
    pattern: new RegExp(`^/api/realms/${R}/clients/${R}/rotate-secret$`),
    type: "client.rotate_secret",
    target: "client",
    realmAt: 1,
    idAt: 2,
  },
  {
    method: "POST",
    pattern: new RegExp(`^/api/realms/${R}/signing-keys/rotate$`),
    type: "signing_key.rotate",
    target: "signing_key",
    realmAt: 1,
  },
  {
    method: "POST",
    pattern: new RegExp(`^/api/realms/${R}/signing-keys/replace$`),
    type: "signing_key.replace",
    target: "signing_key",
    realmAt: 1,
  },
];

function match(method: string, path: string): Action | null {
  for (const route of ROUTES) {
    if (route.method !== method) continue;
    const found = path.match(route.pattern);
    if (!found) continue;
    const decode = (index?: number) => (index ? decodeURIComponent(found[index]) : null);
    // Realm-level changes go in the master realm's log, so the trail survives deleting the realm itself.
    return {
      type: route.type,
      target: route.target,
      realm: decode(route.realmAt),
      id: decode(route.idAt),
      scoped: route.target !== "realm",
    };
  }
  return null;
}

/** The few readable fields of a successful response; anything else (notably client secrets) is ignored. */
function describe(body: unknown): { id?: string; label?: string } {
  if (!body || typeof body !== "object") return {};
  const record = ((body as { client?: unknown }).client ?? body) as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  return {
    id: text(record.id),
    label: text(record.email) ?? text(record.clientId) ?? text(record.name) ?? text(record.alias),
  };
}

export const auditAdminActions = createMiddleware<AppEnv>(async (c, next) => {
  const action = match(c.req.method, c.req.path);
  if (!action) return next();

  // Before the change: what is about to be deleted (it is gone afterwards), and which fields an update sends.
  let label: string | undefined;
  let fields: string[] | undefined;
  const target = action.realm ? await c.var.repositories.realms.getByName(action.realm) : null;
  if (c.req.method === "DELETE" && target && action.id) {
    if (action.target === "user") label = (await new UserRepository(c.env.DB, target.id).get(action.id))?.email;
    if (action.target === "client") label = (await new ClientRepository(c.env.DB, target.id).get(action.id))?.clientId;
    if (action.target === "role") label = (await new RoleRepository(c.env.DB, target.id).get(action.id))?.name;
    if (action.target === "identity_provider")
      label = (await new IdentityProviderRepository(c.env.DB, target.id).get(action.id, ""))?.alias;
  }
  if (c.req.method === "PATCH" || c.req.method === "PUT") {
    const body = (await c.req.raw
      .clone()
      .json()
      .catch(() => null)) as Record<string, unknown> | null;
    if (body && typeof body === "object") fields = Object.keys(body).slice(0, 30);
  }

  await next();

  const status = c.res.status;
  const ok = status >= 200 && status < 300;
  let reason: string | null = null;
  let described: { id?: string; label?: string } = {};
  if (c.res.headers.get("content-type")?.includes("application/json")) {
    const body = await c.res
      .clone()
      .json()
      .catch(() => null);
    if (ok) described = describe(body);
    else
      reason =
        typeof (body as { error?: { code?: unknown } })?.error?.code === "string"
          ? (body as { error: { code: string } }).error.code
          : null;
  }
  if (!ok) reason ??= `http_${status}`;

  // The realm whose log gets the event. A request for a realm that does not exist has nowhere to go.
  const master = action.scoped ? null : await c.var.repositories.realms.getByName(MASTER_REALM);
  const logRealm = action.scoped ? target : master;
  if (!logRealm) return;

  const admin = c.var.admin;
  const machine = c.var.machineAdmin;
  const event: NewAuditEvent = {
    category: "admin",
    type: action.type,
    outcome: ok ? "success" : "failure",
    reason,
    actorId: admin?.id ?? machine?.id,
    actorEmail: admin?.email ?? (machine ? `client:${machine.clientId}` : undefined),
    targetType: action.target,
    targetId: described.id ?? action.id ?? action.realm,
    targetLabel: described.label ?? label ?? action.realm,
    details: {
      ...(action.scoped ? {} : { realm: action.realm ?? described.label }),
      ...(fields ? { fields } : {}),
      status,
    },
  };
  await audit(c, new AuditEventRepository(c.env.DB, logRealm.id), event);
});
