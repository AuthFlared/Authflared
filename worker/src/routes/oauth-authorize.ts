import { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../app";
import { ADMIN_CLIENT_ID, MASTER_REALM } from "../domain/admin";
import { parseRequestedClaims, type RequestedClaims } from "../lib/claims";
import { issuerOf } from "../lib/issuer";
import { readRequestObject } from "../lib/request-object";
import { getSsoToken } from "../lib/sso-cookie";
import type { Realm } from "../schemas/realm";
import type { User } from "../schemas/user";
import { setAttemptCookie } from "../sign-in/attempt";
import { redirectWithCode, type CodeRequest } from "../sign-in/finish";
import { setupNeededPage } from "../views/pages";
import { brandingOf } from "../views/realm-branding";
import { renderPage } from "../views/respond";
import { noAccess, realmDisabledPage, showLoginPage, stop } from "../sign-in/pages";

// Where an application sends people to sign in.
//   GET|POST /realms/{realm}/oauth/authorize   validates the client's request, then shows the sign-in page (or, with a live single
//                                         sign-on session, goes straight back with a code)
// The form posts to oauth-login.ts, oauth-email.ts or a provider (oauth-idp.ts). Exchanging the code is oauth-token.ts.

const CHALLENGE = /^[A-Za-z0-9\-._~]{43,128}$/;
const SCOPE = /^[\x21\x23-\x5B\x5D-\x7E]+( [\x21\x23-\x5B\x5D-\x7E]+)*$/;

export const oauthAuthorizeRoutes = new Hono<AppEnv>();

/** An error the client should receive: sent to the redirect URI that has already been checked against its registered list. */
function redirectError(
  c: Context<AppEnv>,
  redirectUri: string,
  error: string,
  description: string,
  state: string | undefined,
) {
  const url = new URL(redirectUri);
  url.searchParams.set("error", error);
  url.searchParams.set("error_description", description);
  if (state) url.searchParams.set("state", state);
  url.searchParams.set("iss", issuerOf(c.req.url, c.var.realm.name));
  c.header("Cache-Control", "no-store");
  return c.redirect(url.toString(), 302);
}

/**
 * The person this browser is already signed in as, if their single sign-on session may be used for this request. It may not
 * when the session is gone, idle or past its lifetime; the application asked for a fresh sign-in (`prompt=login`) or for one
 * no older than `max_age`; the user is no longer active or is locked; the login hint names someone else; or a second factor is
 * now required that this session never went through (the realm began to require one, or the user enrolled, since).
 */
async function reusableSession(
  c: Context<AppEnv>,
  {
    realm,
    prompts,
    maxAge,
    loginHint,
  }: { realm: Realm; prompts: string[]; maxAge: number | null; loginHint: string | undefined },
): Promise<{ user: User; authTime: number; mfa: boolean } | null> {
  const token = getSsoToken(c);
  if (!token || prompts.includes("login")) return null;
  const session = await c.var.repositories.ssoSessions.touch(token, realm.sessionIdleTimeout);
  if (!session) return null;
  const now = Math.floor(Date.now() / 1000);
  if (maxAge !== null && now - session.authTime > maxAge) return null;
  const found = await c.var.repositories.users.getForSecondStep(session.userId);
  if (!found || found.user.status !== "active" || (found.lockedUntil && found.lockedUntil > now)) return null;
  if (loginHint && loginHint.trim().toLowerCase() !== found.user.email) return null;
  if (!session.mfa) {
    const factor = await c.var.repositories.mfa.get(found.user.id);
    if (realm.requireMfa || factor?.confirmedAt != null) return null;
  }
  return { user: found.user, authTime: session.authTime, mfa: session.mfa };
}

/**
 * OpenID Connect Core 3.1.2.1 requires POST too. It continues as the same request by GET, because browsers leave the single
 * sign-on cookie (SameSite=Lax) out of a form post from another site, and would then ask everyone to sign in again.
 */
oauthAuthorizeRoutes.post("/realms/:realm/oauth/authorize", async (c) => {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(await c.req.parseBody()))
    if (typeof value === "string") query.set(name, value);
  c.header("Cache-Control", "no-store");
  return c.redirect(`${new URL(c.req.url).pathname}?${query}`, 303);
});

oauthAuthorizeRoutes.get("/realms/:realm/oauth/authorize", async (c) => {
  const realm = c.var.realm;
  // A request object replaces the parameters it repeats, so it is unpacked before anything is checked. One that cannot be used is
  // reported further down, once the redirect address is proven. It cannot speak for another client than the address does.
  const { request: rawObject, ...params } = c.req.query();
  const object = rawObject === undefined ? {} : readRequestObject(rawObject);
  const usable =
    object !== null &&
    (["client_id", "response_type"] as const).every(
      (name) => params[name] === undefined || object[name] === undefined || object[name] === params[name],
    );
  const query: Record<string, string | undefined> = usable ? { ...params, ...object } : params;
  // Only refusals are logged here: every sign-in page view would be noise, and the sign-in itself is logged on submit.
  const refuse = async (reason: string, response: Response) => {
    await c.var.record({
      category: "authentication",
      type: "authorize",
      outcome: "failure",
      reason,
      clientId: query.client_id?.slice(0, 128) ?? null,
    });
    return response;
  };
  if (realm.status !== "active") return refuse("realm_disabled", realmDisabledPage(c));

  // 1. Who is asking, and where may we send the answer? Until both are proven, errors are shown here, never redirected.
  const client = query.client_id ? await c.var.repositories.clients.findByClientId(query.client_id) : null;
  // A fresh deployment: the console has no client yet because nobody has opened the setup link.
  if (
    !client &&
    realm.name === MASTER_REALM &&
    query.client_id === ADMIN_CLIENT_ID &&
    (await c.var.repositories.users.summary()).total === 0
  )
    return renderPage(c, setupNeededPage({ origin: new URL(c.req.url).origin }), brandingOf(realm), { status: 503 });
  if (!client || client.status !== "enabled")
    return refuse(
      client ? "client_disabled" : "unknown_client",
      stop(
        c,
        400,
        "Unknown application",
        "This application isn't set up to use this sign-in page. Go back and try again.",
        realm,
      ),
    );
  if (!client.grantTypes.includes("authorization_code"))
    return refuse(
      "grant_not_allowed",
      stop(c, 400, "Sign-in not available", "This application can't use browser sign-in.", realm),
    );
  const redirectUri = query.redirect_uri;
  // Exact string match against the registered list. No prefixes, no patterns, no "the only one registered" shortcut.
  if (!redirectUri || !client.redirectUris.includes(redirectUri))
    return refuse(
      "redirect_uri_mismatch",
      stop(
        c,
        400,
        "Invalid redirect address",
        "The address this application asked us to return to isn't registered for it.",
        realm,
      ),
    );

  // 2. From here the redirect target is trusted, so problems with the request itself go back to the client.
  const state = query.state?.slice(0, 2048);
  // A request object may change any other parameter, so carrying on without it would answer a different question.
  if (!usable)
    return refuse(
      "invalid_request_object",
      redirectError(
        c,
        redirectUri,
        "invalid_request_object",
        "The request object must be an unsigned JWT (alg none) for this client.",
        state,
      ),
    );
  if (query.request_uri !== undefined)
    return refuse(
      "request_uri_not_supported",
      redirectError(c, redirectUri, "request_uri_not_supported", "The request_uri parameter is not supported.", state),
    );
  if (query.response_type !== "code")
    return refuse(
      "unsupported_response_type",
      redirectError(c, redirectUri, "unsupported_response_type", "Only response_type=code is supported.", state),
    );
  const scope = (query.scope ?? "").trim();
  if (scope && (scope.length > 512 || !SCOPE.test(scope)))
    return refuse("invalid_scope", redirectError(c, redirectUri, "invalid_scope", "The scope is malformed.", state));
  if (client.protocol === "oidc" && !scope.split(" ").includes("openid"))
    return refuse(
      "invalid_scope",
      redirectError(c, redirectUri, "invalid_scope", "OpenID Connect requests must include the openid scope.", state),
    );

  const challenge = query.code_challenge;
  const method = query.code_challenge_method ?? (challenge ? "plain" : undefined);
  if (challenge && method !== "S256")
    return refuse(
      "invalid_request",
      redirectError(c, redirectUri, "invalid_request", "code_challenge_method must be S256.", state),
    );
  if (challenge && !CHALLENGE.test(challenge))
    return refuse(
      "invalid_request",
      redirectError(c, redirectUri, "invalid_request", "code_challenge is malformed.", state),
    );
  if (!challenge && (client.requirePkce || client.type === "public"))
    return refuse(
      "pkce_required",
      redirectError(
        c,
        redirectUri,
        "invalid_request",
        "This application requires PKCE: send code_challenge with code_challenge_method=S256.",
        state,
      ),
    );

  // 3. prompt and max_age (OpenID Connect Core 3.1.2.1). Only `none` and `login` change what happens here.
  const prompts = (query.prompt ?? "").split(" ").filter(Boolean);
  if (prompts.includes("none") && prompts.length > 1)
    return refuse(
      "invalid_request",
      redirectError(c, redirectUri, "invalid_request", "prompt=none cannot be combined with other values.", state),
    );
  if (query.max_age !== undefined && !/^\d{1,10}$/.test(query.max_age))
    return refuse(
      "invalid_request",
      redirectError(c, redirectUri, "invalid_request", "max_age must be a non-negative whole number.", state),
    );
  const maxAge = query.max_age === undefined ? null : Number(query.max_age);

  let claims: RequestedClaims | null;
  try {
    claims = parseRequestedClaims(query.claims);
  } catch (error) {
    return refuse("invalid_request", redirectError(c, redirectUri, "invalid_request", (error as Error).message, state));
  }

  // 4. Single sign-on: someone who already signed in to this realm in this browser goes straight back with a code.
  const codeRequest: CodeRequest = {
    redirectUri,
    scope,
    state: state ?? null,
    nonce: query.nonce?.slice(0, 512) ?? null,
    codeChallenge: challenge ?? null,
    codeChallengeMethod: challenge ? "S256" : null,
    claims,
  };
  const existing = await reusableSession(c, { realm, prompts, maxAge, loginHint: query.login_hint });
  if (existing && !(await c.var.repositories.roles.mayUse(existing.user.id, { clientRef: client.id }))) {
    // Signed in to the realm, but not allowed into this application: the same refusal whatever session got them here.
    await c.var.record({
      category: "authentication",
      type: "login",
      outcome: "failure",
      reason: "no_access",
      actorId: existing.user.id,
      actorEmail: existing.user.email,
      clientId: client.clientId,
    });
    if (prompts.includes("none"))
      return refuse(
        "access_denied",
        redirectError(c, redirectUri, "access_denied", "The user may not use this application.", state),
      );
    return noAccess(c, realm, client.name);
  }
  if (existing) {
    await c.var.record({
      category: "authentication",
      type: "login",
      outcome: "success",
      reason: "sso",
      actorId: existing.user.id,
      actorEmail: existing.user.email,
      clientId: client.clientId,
    });
    return redirectWithCode(c, {
      client,
      userId: existing.user.id,
      request: codeRequest,
      authTime: existing.authTime,
      mfa: existing.mfa,
    });
  }
  if (prompts.includes("none"))
    return refuse(
      "login_required",
      redirectError(c, redirectUri, "login_required", "The user is not signed in.", state),
    );

  const token = await c.var.repositories.sessions.create({
    ...codeRequest,
    clientRef: client.id,
    loginHint: query.login_hint?.slice(0, 254) ?? null,
  });
  setAttemptCookie(c, token);
  return showLoginPage(c, { client, token, redirectUri }, { email: query.login_hint });
});
