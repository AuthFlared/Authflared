import { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../app";
import { readAccessToken } from "../lib/access-token";
import { authenticate, fail, NO_STORE, single } from "../lib/oauth-http";
import type { Client } from "../schemas/client";

// Token introspection (RFC 7662): a backend asks whether a token is still good, and what it grants.
//   POST /realms/{realm}/oauth/introspect
// This is the one way to learn that a token was revoked before it expired. A confidential client authenticates, exactly
// as at the token endpoint, and may ask about tokens issued to itself: access tokens and refresh tokens. Anything else,
// whether unknown, expired, revoked, or another client's, gets the same `{"active": false}`, so the answer reveals nothing.

const INACTIVE = { active: false as const };
const looksLikeJwt = (token: string) => token.split(".").length === 3;

/** Drops the members a token does not carry, so the answer has no nulls. */
const present = <T extends Record<string, unknown>>(claims: T) =>
  Object.fromEntries(Object.entries(claims).filter(([, value]) => value !== null && value !== undefined));

async function describeAccessToken(c: Context<AppEnv>, token: string, client: Client) {
  const claims = await readAccessToken(c, token);
  if (!claims || claims.clientId !== client.clientId) return null;
  if (claims.sid && !(await c.var.repositories.refreshTokens.isFamilyActive(claims.sid))) return null;

  let username: string | null = null;
  if (claims.sub === claims.clientId) {
    // A service token: only while the client may still use the grant and every scope it carries.
    const allowed = await c.var.repositories.clients.serviceScopes(client.id);
    if (!client.grantTypes.includes("client_credentials")) return null;
    if (!claims.scope.split(" ").every((name) => allowed.includes(name))) return null;
  } else {
    const user = await c.var.repositories.users.get(claims.sub);
    if (!user || user.status !== "active") return null;
    username = user.email;
  }
  return present({
    active: true,
    scope: claims.scope,
    client_id: claims.clientId,
    username,
    token_type: "Bearer",
    exp: claims.exp,
    iat: claims.iat,
    nbf: claims.nbf,
    sub: claims.sub,
    aud: claims.clientId,
    iss: claims.iss,
    jti: claims.jti,
  });
}

async function describeRefreshToken(c: Context<AppEnv>, token: string, client: Client) {
  const grant = await c.var.repositories.refreshTokens.inspect(token, client.id);
  if (!grant) return null;
  const user = await c.var.repositories.users.get(grant.userId);
  if (!user || user.status !== "active") return null;
  return present({
    active: true,
    scope: grant.scope,
    client_id: client.clientId,
    username: user.email,
    exp: grant.expiresAt,
    iat: grant.issuedAt,
    sub: user.id,
  });
}

export const oauthIntrospectRoutes = new Hono<AppEnv>();

oauthIntrospectRoutes.post("/realms/:realm/oauth/introspect", async (c) => {
  const failure = async (response: Response) => {
    await c.var.record({
      category: "authentication",
      type: "introspect",
      outcome: "failure",
      reason: c.get("auditReason") ?? `http_${response.status}`,
      clientId: c.get("auditClientId"),
    });
    return response;
  };

  if (c.var.realm.status !== "active") return failure(fail(c, 400, "invalid_request", "This realm is disabled."));
  if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded"))
    return failure(fail(c, 400, "invalid_request", "Send the request as application/x-www-form-urlencoded."));
  const form = (await c.req.parseBody({ all: true })) as Record<string, unknown>;

  const authenticated = await authenticate(c, form);
  if ("response" in authenticated) return failure(authenticated.response);
  const { client } = authenticated;
  // Introspection answers with personal data, so it is for backends that can keep a secret, not for public clients.
  if (client.type !== "confidential")
    return failure(fail(c, 401, "invalid_client", "Token introspection needs a confidential client."));

  const token = single(form, "token");
  if (!token) return failure(fail(c, 400, "invalid_request", "token is required."));

  const found = looksLikeJwt(token)
    ? await describeAccessToken(c, token, client)
    : await describeRefreshToken(c, token, client);
  return c.json(found ?? INACTIVE, 200, NO_STORE);
});
