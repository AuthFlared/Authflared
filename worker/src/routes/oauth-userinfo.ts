import { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../app";
import { readAccessToken } from "../lib/access-token";
import { CORS, NO_STORE } from "../lib/oauth-http";

// UserInfo (OpenID Connect Core §5.3): an application sends the access token it was given and gets back the claims
// the token's scope allows. GET and POST are both required by the spec. The token goes in the Authorization header only.
//   GET|POST /realms/{realm}/oauth/userinfo
// Plain Hono rather than an OpenAPI route: errors follow RFC 6750 (WWW-Authenticate), not the admin API's JSON.

const BEARER = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/;

const invalidToken = (c: Context<AppEnv>, challenge = 'Bearer error="invalid_token"') =>
  c.body(null, 401, { ...NO_STORE, ...CORS, "WWW-Authenticate": challenge });

export const oauthUserinfoRoutes = new Hono<AppEnv>();

oauthUserinfoRoutes.options("/realms/:realm/oauth/userinfo", (c) =>
  c.body(null, 204, {
    ...CORS,
    "Access-Control-Allow-Methods": "GET, POST",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
  }),
);

async function userinfo(c: Context<AppEnv>) {
  const header = c.req.header("authorization");
  if (!header) return invalidToken(c, "Bearer"); // RFC 6750 §3.1: no credentials, no error code
  const token = header.match(BEARER)?.[1];
  if (!token) return invalidToken(c);

  const claims = await readAccessToken(c, token);
  // A service token's subject is the client itself, so there is no person to describe.
  if (!claims || claims.sub === claims.clientId) return invalidToken(c);
  // A logged-out sign-in stops working at once, not when the token expires (the same rule the admin API applies).
  if (claims.sid && !(await c.var.repositories.refreshTokens.isFamilyActive(claims.sid))) return invalidToken(c);

  const client = await c.var.repositories.clients.findByClientId(claims.clientId);
  const user = await c.var.repositories.users.get(claims.sub);
  if (!client || client.status !== "enabled" || !user || user.status !== "active") return invalidToken(c);
  if (!(await c.var.repositories.roles.mayUse(user.id, { clientRef: client.id }))) return invalidToken(c);

  const scopes = claims.scope.split(" ");
  if (!scopes.includes("openid"))
    return c.json(
      { error: "insufficient_scope", error_description: "The token was not issued with the openid scope." },
      403,
      {
        ...NO_STORE,
        ...CORS,
        "WWW-Authenticate": 'Bearer error="insufficient_scope", scope="openid"',
      },
    );

  return c.json(
    {
      sub: user.id,
      ...(scopes.includes("profile") ? { name: user.displayName } : {}),
      ...(scopes.includes("email") ? { email: user.email, email_verified: user.emailVerified } : {}),
    },
    200,
    { ...NO_STORE, ...CORS },
  );
}

oauthUserinfoRoutes.get("/realms/:realm/oauth/userinfo", userinfo);
oauthUserinfoRoutes.post("/realms/:realm/oauth/userinfo", userinfo);
