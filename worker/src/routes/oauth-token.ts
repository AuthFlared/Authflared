import { Hono } from "hono";
import type { AppEnv } from "../app";
import { looksLikeUserId } from "../domain/client-rules";
import { JWKS_MAX_AGE_SECONDS } from "../domain/signing-keys";
import { ACR_MFA, ACR_ONE_FACTOR, claimsAbout, type RequestedClaims } from "../lib/claims";
import { issuerOf } from "../lib/issuer";
import { signJwt } from "../lib/jwt";
import { authenticate, CORS, fail, NO_STORE, single, type OAuthContext } from "../lib/oauth-http";
import { bytesToBase64Url, timingSafeEqual } from "../lib/secret";
import { allowedScopeNames, SERVICE_TOKEN_TTL_SECONDS } from "../lib/service";
import { signInIdOf } from "../repositories/authorization-codes";
import type { Client } from "../schemas/client";
import type { Realm } from "../schemas/realm";
import type { User } from "../schemas/user";

// The machine half of OAuth 2.0 / OpenID Connect: where an application exchanges what it was given for tokens, and where
// it finds the keys to check them with.
//   POST /realms/{realm}/oauth/token   authorization_code, refresh_token and client_credentials grants (RFC 6749, with PKCE, RFC 7636)
//   POST /realms/{realm}/oauth/revoke  logout: ends the sign-in a refresh token belongs to (RFC 7009)
//   GET  /realms/{realm}/oauth/jwks    the realm's public signing keys (RFC 7517)
// (userinfo and introspection are in oauth-userinfo.ts and oauth-introspect.ts.)
// Plain Hono rather than OpenAPI routes: errors here are {error, error_description} as OAuth clients expect, not the admin
// API's {error: {code, message}}.

const PKCE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const CODE_ERROR = "The authorization code is invalid, expired, or was already used.";
const REFRESH_ERROR = "The refresh token is invalid, expired, or was already used.";

async function s256(verifier: string): Promise<string> {
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

/** Whether a scope string (space-separated) contains `name`. */
const hasScope = (scope: string, name: string) => scope.split(" ").includes(name);

// `sid` is the sign-in (refresh token family) the tokens belong to. It lets a resource server see that a logout has happened.
type Issue = {
  c: OAuthContext;
  realm: Realm;
  client: Client;
  user: User;
  scope: string;
  nonce: string | null;
  refreshToken?: string;
  sid?: string;
  /** When the person last proved who they are. Only known on the first exchange of a code; refreshed ID tokens leave it out. */
  authTime?: number | null;
  /** Whether that used a second factor. Left out of refreshed ID tokens for the same reason. */
  mfa?: boolean | null;
  /** Claims the application asked for by name in its authorization request. */
  claims?: RequestedClaims | null;
};

/** Builds the token response: an access token, an ID token when the scope asks for one, and the refresh token if there is one. */
async function tokenResponse(
  { c, realm, client, user, scope, nonce, refreshToken, sid, authTime, mfa, claims }: Issue,
  secret: string,
) {
  c.set("auditUser", { id: user.id, email: user.email });
  c.set("auditClientId", client.clientId);
  const signer = await c.var.repositories.keys.signer(secret);
  const iss = issuerOf(c.req.url, realm.name);
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + realm.accessTokenTtl;
  // The person's role names, read now, so a role taken away stops appearing on the next token or refresh.
  const roles = (await c.var.repositories.roles.rolesOfUser(user.id)).map((role) => role.name);

  const accessToken = await signJwt(
    signer.key,
    signer.kid,
    {
      iss,
      sub: user.id,
      aud: client.clientId,
      client_id: client.clientId,
      scope,
      roles,
      iat,
      exp,
      jti: crypto.randomUUID(),
      ...(sid ? { sid } : {}),
      // UserInfo reads this back: it only ever sees the access token.
      ...(claims?.userinfo.length ? { userinfo_claims: claims.userinfo } : {}),
    },
    { typ: "at+jwt" },
  );

  let idToken: string | undefined;
  if (hasScope(scope, "openid")) {
    idToken = await signJwt(signer.key, signer.kid, {
      iss,
      sub: user.id,
      aud: client.clientId,
      iat,
      exp,
      ...(nonce ? { nonce } : {}),
      ...(authTime ? { auth_time: authTime } : {}),
      ...(mfa === true ? { acr: ACR_MFA } : mfa === false ? { acr: ACR_ONE_FACTOR } : {}),
      // Only what was asked for by name: the scopes release their claims at UserInfo (OpenID Connect Core section 5.4).
      ...claimsAbout(user, claims?.id_token ?? []),
    });
  }

  return c.json(
    {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: realm.accessTokenTtl,
      scope,
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
      ...(idToken ? { id_token: idToken } : {}),
    },
    200,
    { ...NO_STORE, ...CORS },
  );
}

export const oauthTokenRoutes = new Hono<AppEnv>();

oauthTokenRoutes.options("/realms/:realm/oauth/token", (c) =>
  c.body(null, 204, {
    ...CORS,
    "Access-Control-Allow-Methods": "POST",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
  }),
);

oauthTokenRoutes.post("/realms/:realm/oauth/token", async (c) => {
  const response = await handleToken(c);
  const ok = response.status === 200;
  const user = c.get("auditUser");
  await c.var.record({
    category: "authentication",
    type: c.get("auditType") ?? "token",
    outcome: ok ? "success" : "failure",
    reason: ok ? null : (c.get("auditReason") ?? `http_${response.status}`),
    actorId: user?.id,
    actorEmail: user?.email,
    clientId: c.get("auditClientId"),
  });
  return response;
});

async function handleToken(c: OAuthContext): Promise<Response> {
  const realm = c.var.realm;
  if (realm.status !== "active") return fail(c, 400, "invalid_request", "This realm is disabled.");
  const secret = c.var.signingSecret;
  if (!secret) {
    console.error("SIGNING_KEY_SECRET is missing or shorter than 32 characters; refusing to issue tokens.");
    return fail(c, 500, "server_error", "The server is not configured to issue tokens.");
  }

  if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) {
    return fail(c, 400, "invalid_request", "Send the request as application/x-www-form-urlencoded.");
  }
  const form = (await c.req.parseBody({ all: true })) as Record<string, unknown>;

  const authenticated = await authenticate(c, form);
  if ("response" in authenticated) return authenticated.response;
  const { client } = authenticated;

  const grantType = single(form, "grant_type");
  if (!grantType) return fail(c, 400, "invalid_request", "grant_type is required.");
  if (grantType !== "authorization_code" && grantType !== "refresh_token" && grantType !== "client_credentials")
    return fail(c, 400, "unsupported_grant_type", `The ${grantType} grant is not supported.`);
  if (!client.grantTypes.includes(grantType))
    return fail(c, 400, "unauthorized_client", "This application is not allowed to use that grant.");

  c.set("auditType", grantType === "refresh_token" ? "refresh" : "token");
  if (grantType === "client_credentials") return clientCredentialsGrant(c, form, client, secret);
  return grantType === "authorization_code"
    ? authorizationCodeGrant(c, form, client, secret)
    : refreshTokenGrant(c, form, client, secret);
}

async function authorizationCodeGrant(c: OAuthContext, form: Record<string, unknown>, client: Client, secret: string) {
  const code = single(form, "code");
  const redirectUri = single(form, "redirect_uri");
  const verifier = single(form, "code_verifier");
  if (!code || !redirectUri || verifier === null)
    return fail(c, 400, "invalid_request", "code and redirect_uri are required.");
  const invalid = () => fail(c, 400, "invalid_grant", CODE_ERROR);

  // Redeeming marks the code used before anything else is checked, so a failed attempt below burns it. One try per code.
  const issued = await c.var.repositories.codes.consume(code);
  if (!issued) {
    // A code that comes back may have been stolen, and either copy may have been first: end the sign-in it started
    // (RFC 6749 section 4.1.2). Does nothing for a code that never existed or belongs to another client.
    await c.var.repositories.refreshTokens.revokeFamily(await signInIdOf(code), undefined, client.id);
    return invalid();
  }
  if (issued.clientRef !== client.id || issued.redirectUri !== redirectUri) return invalid();

  if (issued.codeChallenge) {
    if (!verifier || !PKCE_VERIFIER.test(verifier) || !timingSafeEqual(await s256(verifier), issued.codeChallenge))
      return invalid();
  } else if (verifier || client.requirePkce || client.type === "public") {
    return invalid(); // a verifier with no challenge to check it against, or a code that skipped a PKCE requirement
  }

  const user = await c.var.repositories.users.get(issued.userId);
  if (!user || user.status !== "active") return invalid();
  // Roles can be taken away after the code was issued or the refresh token was granted: check again before any token.
  if (!(await c.var.repositories.roles.mayUse(user.id, { clientRef: client.id }))) return invalid();

  const realm = c.var.realm;
  const sid = client.grantTypes.includes("refresh_token") ? await signInIdOf(code) : undefined;
  const refreshToken = sid
    ? await c.var.repositories.refreshTokens.issue(
        { clientRef: client.id, userId: user.id, scope: issued.scope, familyId: sid, claims: issued.claims },
        realm.refreshTokenTtl,
      )
    : undefined;
  if (refreshToken === null) return invalid();
  return tokenResponse(
    {
      c,
      realm,
      client,
      user,
      scope: issued.scope,
      nonce: issued.nonce,
      refreshToken,
      sid,
      authTime: issued.authTime,
      mfa: issued.mfa,
      claims: issued.claims,
    },
    secret,
  );
}

async function refreshTokenGrant(c: OAuthContext, form: Record<string, unknown>, client: Client, secret: string) {
  const token = single(form, "refresh_token");
  const requested = single(form, "scope");
  if (!token || requested === null) return fail(c, 400, "invalid_request", "refresh_token is required.");
  const invalid = () => fail(c, 400, "invalid_grant", REFRESH_ERROR);

  const realm = c.var.realm;
  // A public client has no secret, so a stolen refresh token is usable by anyone: it always rotates (RFC 9700 section 4.14.2).
  const rotate = client.type === "public" || realm.refreshTokenRotation;
  const grant = await c.var.repositories.refreshTokens.redeem(token, client.id, rotate);
  if (!grant) return invalid();

  // A refresh may ask for less than was originally granted, never more.
  const granted = grant.scope.split(" ").filter(Boolean);
  const asked = requested ? requested.split(" ").filter(Boolean) : granted;
  if (asked.some((name) => !granted.includes(name)))
    return fail(c, 400, "invalid_scope", "The requested scope exceeds what was originally granted.");
  const scope = asked.join(" ");

  const user = await c.var.repositories.users.get(grant.userId);
  if (!user || user.status !== "active") return invalid();
  // Roles can be taken away after the code was issued or the refresh token was granted: check again before any token.
  if (!(await c.var.repositories.roles.mayUse(user.id, { clientRef: client.id }))) return invalid();

  // With rotation, the client trades its token for a new one in the same family. Without it, the token stays valid and is not reissued.
  const refreshToken = rotate
    ? await c.var.repositories.refreshTokens.issue(
        { clientRef: client.id, userId: user.id, scope: grant.scope, familyId: grant.familyId, claims: grant.claims },
        realm.refreshTokenTtl,
      )
    : undefined;
  if (refreshToken === null) return invalid(); // the sign-in was ended while this request was running
  return tokenResponse(
    { c, realm, client, user, scope, nonce: null, refreshToken, sid: grant.familyId, claims: grant.claims },
    secret,
  );
}

/**
 * Machine-to-machine access (RFC 6749 §4.4). It is deliberately narrow:
 *   - in the master realm only for the admin scopes (ADMIN_SERVICE_SCOPES), which a human administrator must allow for that client;
 *     in every other realm only for SERVICE_SCOPES;
 *   - only for confidential clients, and only for scopes someone explicitly allowed for that client (service_scopes,
 *     empty by default), so a client that merely lists the grant gets nothing;
 *   - only names from the fixed SERVICE_SCOPES list, a short-lived access token, no refresh token and no ID token.
 * The token's subject is the client itself, not a person, and `subject_type: "service"` says so.
 */
async function clientCredentialsGrant(c: OAuthContext, form: Record<string, unknown>, client: Client, secret: string) {
  const realm = c.var.realm;
  if (client.type !== "confidential")
    return fail(c, 400, "unauthorized_client", "This application is not allowed to use that grant.");
  // New clients cannot have such an ID; this stops one created before that rule from getting a token that names a person.
  if (looksLikeUserId(client.clientId))
    return fail(c, 400, "unauthorized_client", "This client's ID looks like a user ID. Register it under another ID.");

  const requested = single(form, "scope");
  if (requested === null) return fail(c, 400, "invalid_request", "A parameter was sent more than once.");
  const asked = (requested ?? "").split(" ").filter(Boolean);
  const allowed = await c.var.repositories.clients.serviceScopes(client.id);
  // In the master realm the only scopes are the admin ones, in every other realm only service scopes: one never stands in for the other.
  const grantable = allowedScopeNames(realm.name);
  if (asked.length === 0 || asked.some((name) => !grantable.includes(name) || !allowed.includes(name))) {
    return fail(c, 400, "invalid_scope", "This application is not allowed to request that scope.");
  }
  const scope = asked.join(" ");

  const signer = await c.var.repositories.keys.signer(secret);
  const iat = Math.floor(Date.now() / 1000);
  const ttl = Math.min(realm.accessTokenTtl, SERVICE_TOKEN_TTL_SECONDS);
  const accessToken = await signJwt(
    signer.key,
    signer.kid,
    {
      iss: issuerOf(c.req.url, realm.name),
      sub: client.clientId,
      subject_type: "service",
      aud: client.clientId,
      client_id: client.clientId,
      scope,
      roles: (await c.var.repositories.roles.rolesOfClient(client.id)).map((role) => role.name),
      iat,
      exp: iat + ttl,
      jti: crypto.randomUUID(),
    },
    { typ: "at+jwt" },
  );
  return c.json({ access_token: accessToken, token_type: "Bearer", expires_in: ttl, scope }, 200, {
    ...NO_STORE,
    ...CORS,
  });
}

oauthTokenRoutes.options("/realms/:realm/oauth/revoke", (c) =>
  c.body(null, 204, {
    ...CORS,
    "Access-Control-Allow-Methods": "POST",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
  }),
);

// Token revocation (RFC 7009): ends the application's tokens. This revokes the refresh token and every token from the
// same sign-in. Ending the browser's single sign-on session as well is /oauth/logout. Access tokens are self-contained and simply expire,
// but a resource server that checks `sid` (the admin API does) stops accepting them immediately.
oauthTokenRoutes.post("/realms/:realm/oauth/revoke", async (c) => {
  if (c.var.realm.status !== "active") return fail(c, 400, "invalid_request", "This realm is disabled.");
  if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) {
    return fail(c, 400, "invalid_request", "Send the request as application/x-www-form-urlencoded.");
  }
  const form = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
  const authenticated = await authenticate(c, form);
  const logout = (outcome: "success" | "failure", reason: string | null, user?: { id: string; email: string }) =>
    c.var.record({
      category: "authentication",
      type: "logout",
      outcome,
      reason,
      actorId: user?.id,
      actorEmail: user?.email,
      clientId: c.get("auditClientId"),
    });
  if ("response" in authenticated) {
    await logout("failure", c.get("auditReason") ?? "invalid_client");
    return authenticated.response;
  }

  const token = single(form, "token");
  if (!token) {
    await logout("failure", "invalid_request");
    return fail(c, 400, "invalid_request", "token is required.");
  }
  // The answer is the same whether or not the token was found, was another client's, or was an access token (RFC 7009 §2.2).
  // The log is not part of the answer, so it records only a real logout.
  const ended = await c.var.repositories.refreshTokens.revoke(token, authenticated.client.id);
  if (ended) {
    const user = await c.var.repositories.users.get(ended.userId);
    c.set("auditClientId", authenticated.client.clientId);
    await logout("success", null, user ? { id: user.id, email: user.email } : { id: ended.userId, email: "" });
  }
  return c.body(null, 200, { ...NO_STORE, ...CORS });
});

oauthTokenRoutes.get("/realms/:realm/oauth/jwks", async (c) => {
  if (c.var.realm.status !== "active")
    return c.json({ error: { code: "realm_unavailable", message: `Realm "${c.var.realm.name}" is disabled.` } }, 404);
  const secret = c.var.signingSecret;
  if (!secret) {
    console.error("SIGNING_KEY_SECRET is missing or shorter than 32 characters; cannot publish signing keys.");
    return c.json({ error: { code: "server_error", message: "The server is not configured to issue tokens." } }, 500);
  }
  // Public keys change rarely and relying parties fetch this often, so let them cache it briefly.
  return c.json({ keys: await c.var.repositories.keys.publicKeys(secret) }, 200, {
    ...CORS,
    "Cache-Control": `public, max-age=${JWKS_MAX_AGE_SECONDS}`,
  });
});
