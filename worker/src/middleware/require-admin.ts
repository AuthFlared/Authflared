import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../app";
import { audit } from "../lib/audit";
import { verifyJwt } from "../lib/jwt";
import { issuerOf } from "../lib/issuer";
import { ADMIN_CLIENT_ID, MACHINE_ADMIN_SCOPE, MASTER_REALM } from "../domain/admin";
import { ClientRepository } from "../repositories/clients";
import { DOCS_PATH } from "../docs";
import { OPENAPI_PATH } from "../openapi";
import { HEALTH_PATH } from "../routes/health";

// The only /api paths that answer without an admin token.
const PUBLIC_API_PATHS: readonly string[] = [HEALTH_PATH, OPENAPI_PATH, DOCS_PATH];
import { AuditEventRepository } from "../repositories/audit-events";
import { RefreshTokenRepository } from "../repositories/refresh-tokens";
import { SigningKeyRepository } from "../repositories/signing-keys";
import { UserRepository } from "../repositories/users";

const unauthorized = (c: Context<AppEnv>) =>
  c.json({ error: { code: "unauthorized", message: "A valid admin access token is required." } }, 401, {
    "WWW-Authenticate": 'Bearer realm="authflared-admin"',
  });

const BEARER = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/;

/**
 * What a machine admin may call: the service-client slice of the admin API, in realms other than master. Handlers narrow it
 * further (only clients that are service clients, only the scopes in MACHINE_GRANTABLE_SERVICE_SCOPES). Anything else is a 403.
 */
const MACHINE_ROUTES: { method: string; path: RegExp }[] = [
  { method: "GET", path: /^\/api\/realms\/([^/]+)\/clients$/ },
  { method: "POST", path: /^\/api\/realms\/([^/]+)\/clients$/ },
  { method: "GET", path: /^\/api\/realms\/([^/]+)\/clients\/(?!summary$)[^/]+$/ },
  { method: "POST", path: /^\/api\/realms\/([^/]+)\/clients\/[^/]+\/rotate-secret$/ },
  { method: "GET", path: /^\/api\/realms\/([^/]+)\/clients\/[^/]+\/service-scopes$/ },
  { method: "PUT", path: /^\/api\/realms\/([^/]+)\/clients\/[^/]+\/service-scopes$/ },
];
const machineMayCall = (method: string, path: string) =>
  MACHINE_ROUTES.some((route) => {
    if (route.method !== method) return false;
    const match = path.match(route.path);
    return match !== null && match[1] !== MASTER_REALM;
  });

/**
 * Guards the admin API. The caller must present an access token that the `master` realm issued to the admin console, and
 * the user it names must still be an active master-realm user and its sign-in must not have been logged out, so disabling an
 * admin or signing out takes effect on the next request.
 * Every failure answers the same 401 so it does not reveal which check failed; the audit log, which only administrators
 * read, records which one. Requests that carry no Authorization header at all are not logged, so scanners cannot fill the log.
 */
export const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  if (PUBLIC_API_PATHS.includes(c.req.path)) return next();

  const sent = Boolean(c.req.header("authorization"));
  if (!sent) return unauthorized(c);

  const master = await c.var.repositories.realms.getByName(MASTER_REALM);
  const refuse = async (reason: string, actor?: { id: string; email: string }) => {
    if (master) {
      await audit(c, new AuditEventRepository(c.env.DB, master.id), {
        category: "admin",
        type: "admin_access",
        outcome: "failure",
        reason,
        actorId: actor?.id,
        actorEmail: actor?.email,
        details: { method: c.req.method, path: c.req.path },
      });
    }
    return unauthorized(c);
  };

  const token = c.req.header("authorization")?.match(BEARER)?.[1];
  if (!token) return refuse("malformed_header");
  const secret = c.var.signingSecret;
  if (!secret) return refuse("not_configured");
  if (!master || master.status !== "active") return refuse("realm_unavailable");

  // verifyJwt pins RS256 and matches the header's kid to the key, so only the master realm's own keys can pass.
  let verified = null;
  for (const key of await new SigningKeyRepository(c.env.DB, master.id).publicKeys(secret)) {
    verified = await verifyJwt(token, key);
    if (verified) break;
  }
  if (!verified) return refuse("bad_signature");
  if (verified.header.typ !== "at+jwt") return refuse("wrong_token_type");

  const { iss, sub, sid, aud, client_id: clientId, scope, exp, nbf } = verified.payload;
  const now = Math.floor(Date.now() / 1000);
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (typeof exp === "number" && exp <= now) return refuse("token_expired");

  // A machine: a token issued to a client for itself (sub is the client), never to the admin console.
  if (typeof clientId === "string" && clientId !== ADMIN_CLIENT_ID && sub === clientId) {
    const clients = new ClientRepository(c.env.DB, master.id);
    if (
      iss !== issuerOf(c.req.url, MASTER_REALM) ||
      !audiences.includes(clientId) ||
      typeof scope !== "string" ||
      !scope.split(" ").includes(MACHINE_ADMIN_SCOPE) ||
      typeof exp !== "number" ||
      (nbf !== undefined && (typeof nbf !== "number" || nbf > now))
    )
      return refuse("invalid_claims");
    // Re-read the client on every call, so disabling it or taking its scope away stops it at once.
    const client = await clients.findByClientId(clientId);
    if (
      !client ||
      client.status !== "enabled" ||
      client.type !== "confidential" ||
      !client.grantTypes.includes("client_credentials") ||
      !(await clients.serviceScopes(client.id)).includes(MACHINE_ADMIN_SCOPE)
    )
      return refuse("client_not_allowed");
    if (!machineMayCall(c.req.method, c.req.path)) return refuse("machine_route_not_allowed");
    c.set("machineAdmin", client);
    return next();
  }
  if (
    iss !== issuerOf(c.req.url, MASTER_REALM) ||
    clientId !== ADMIN_CLIENT_ID ||
    !audiences.includes(ADMIN_CLIENT_ID) ||
    typeof sub !== "string" ||
    typeof sid !== "string" ||
    typeof exp !== "number" ||
    (nbf !== undefined && (typeof nbf !== "number" || nbf > now))
  )
    return refuse("invalid_claims");

  // `sid` names the sign-in. Once the administrator logs out (or the session is revoked) it has no live refresh token left.
  if (!(await new RefreshTokenRepository(c.env.DB, master.id).isFamilyActive(sid)))
    return refuse("session_ended", { id: sub, email: "" });

  const admin = await new UserRepository(c.env.DB, master.id).get(sub);
  if (!admin || admin.status !== "active")
    return refuse(
      admin ? "user_inactive" : "unknown_user",
      admin ? { id: admin.id, email: admin.email } : { id: sub, email: "" },
    );

  c.set("admin", admin);
  await next();
});
