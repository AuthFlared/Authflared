import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../app";
import { issuerOf } from "../lib/issuer";
import { verifyJwt } from "../lib/jwt";
import { isServiceScope, type ServiceScope } from "../lib/service";
import { MASTER_REALM } from "../domain/admin";

const BEARER = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/;

const unauthorized = (c: Context<AppEnv>) =>
  c.json({ error: "invalid_token", error_description: "A valid service access token is required." }, 401, {
    "WWW-Authenticate": 'Bearer error="invalid_token"',
    "Cache-Control": "no-store",
  });

/**
 * Guards a machine endpoint under /realms/:realm/…. The caller must hold a client_credentials token that THIS realm
 * issued, for the scope the route needs, and every request re-checks the client in the database, so disabling a client
 * (or taking its grant or scope away) revokes it at once rather than when its token expires. Every failure is the same 401.
 * Needs withRealmScope to have run first. Never answers in the master realm.
 */
export const requireService = (scope: ServiceScope) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const realm = c.var.realm;
    const token = c.req.header("authorization")?.match(BEARER)?.[1];
    const secret = c.var.signingSecret;
    if (!token || !secret || realm.status !== "active" || realm.name === MASTER_REALM || !isServiceScope(scope))
      return unauthorized(c);

    // Only this realm's own keys can verify, and verifyJwt pins RS256 and matches the key id.
    let verified = null;
    for (const key of await c.var.repositories.keys.publicKeys(secret)) {
      verified = await verifyJwt(token, key);
      if (verified) break;
    }
    if (!verified || verified.header.typ !== "at+jwt") return unauthorized(c);

    const { iss, sub, aud, client_id: clientId, scope: granted, exp, nbf } = verified.payload;
    const now = Math.floor(Date.now() / 1000);
    const audiences = Array.isArray(aud) ? aud : [aud];
    if (
      iss !== issuerOf(c.req.url, realm.name) ||
      typeof clientId !== "string" ||
      sub !== clientId ||
      !audiences.includes(clientId) ||
      typeof granted !== "string" ||
      !granted.split(" ").includes(scope) ||
      typeof exp !== "number" ||
      exp <= now ||
      (nbf !== undefined && (typeof nbf !== "number" || nbf > now))
    )
      return unauthorized(c);

    const client = await c.var.repositories.clients.findByClientId(clientId);
    if (
      !client ||
      client.status !== "enabled" ||
      client.type !== "confidential" ||
      !client.grantTypes.includes("client_credentials") ||
      !(await c.var.repositories.clients.serviceScopes(client.id)).includes(scope)
    )
      return unauthorized(c);

    c.set("serviceClient", client);
    await next();
  });
