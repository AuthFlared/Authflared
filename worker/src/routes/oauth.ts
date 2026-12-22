import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Context } from "hono";
import type { AppEnv } from "../app";
import { ACCOUNT_LOCKOUT } from "../domain/lockout";
import { generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode } from "../lib/recovery-codes";
import { open as openSealed, seal } from "../lib/seal";
import { qrSvg } from "../lib/qr";
import { base32Encode, generateTotpSecret, matchTotp, otpauthUri } from "../lib/totp";
import { issuerOf } from "../lib/issuer";
import { mailerConfigured } from "../lib/mailer";
import { clientIp, withinLimit } from "../lib/rate-limit";
import { getSsoToken, setSsoCookie } from "../lib/sso-cookie";
import { verifyPassword, spendPasswordTime } from "../lib/password";
import { withHtmlRealmScope } from "../middleware/repositories";
import type { LoginSession } from "../repositories/login-sessions";
import type { UserRepository } from "../repositories/users";
import type { Client } from "../schemas/client";
import type { Realm } from "../schemas/realm";
import type { User } from "../schemas/user";
import { errorPage, loginPage, mfaChallengePage, mfaEnrollPage, recoveryCodesPage } from "../views/pages";
import { providerBrand } from "../views/provider-brands";
import { renderPage, renderTooManyRequests } from "../views/respond";
import { brandingOf } from "../views/realm-branding";

// The browser-facing half of OAuth 2.0 / OpenID Connect: the URL a client sends people to, and the form they sign in with.
//   GET  /realms/{realm}/oauth/authorize   validates the client's request, then shows the sign-in page
//   POST /realms/{realm}/oauth/login       checks the password, then sends the browser back to the client with a code
//                                          (or, when a second factor applies, to the second step below)
//   POST /realms/{realm}/oauth/mfa         the second step: a TOTP code, a recovery code, or first-time enrollment
// Exchanging that code for tokens is a separate (token) endpoint.

export const COOKIE = "af_login";
// Second step. A person has this long between the right password and the right code; this many wrong codes end the attempt.
const MFA_STEP_SECONDS = 5 * 60;
const MFA_MAX_FAILURES = 5;
const MFA_TOTP_PURPOSE = "authflared-mfa-totp-v1";
/** What the sealed TOTP secret is bound to, so a row copied to another user or realm will not open. */
const mfaAad = (realmId: string, userId: string) => `${realmId}:${userId}`;
const CHALLENGE = /^[A-Za-z0-9\-._~]{43,128}$/;
const SCOPE = /^[\x21\x23-\x5B\x5D-\x7E]+( [\x21\x23-\x5B\x5D-\x7E]+)*$/;

/** What the page's form-action policy must allow for a redirect: the origin of a web URL, or the scheme of an app link (`com.example.app:`). */
export function originOf(uri: string) {
  const url = new URL(uri);
  return url.origin === "null" ? url.protocol : url.origin;
}
export function secure(c: Context) {
  return new URL(c.req.url).protocol === "https:";
}
export function cookiePath(realm: Realm) {
  return `/realms/${realm.name}/oauth`;
}
/** The "Sign in with ..." buttons: one plain link per enabled identity provider. Links, not forms, so the page's form-action policy never has to name a provider. */
export async function providerLinks(c: Context<AppEnv>, realm: Realm) {
  return (await c.var.repositories.identityProviders.enabled()).map((provider) => ({
    label: provider.displayName,
    brand: providerBrand(provider.issuer),
    href: `/realms/${realm.name}/oauth/idp/login/${provider.alias}`,
  }));
}
/** The "Forgot your password?" link, offered only when this deployment can actually email one. */
export function forgotPasswordUrl(c: Context<AppEnv>, realm: Realm) {
  return mailerConfigured(c.env) ? `/realms/${realm.name}/forgot-password` : undefined;
}

/** The "Email me a sign-in code" button: offered when the realm turned it on and this deployment can both email a code and key its hash. */
export function emailCodeUrl(c: Context<AppEnv>, realm: Realm) {
  return realm.loginMethods.includes("email_otp") && mailerConfigured(c.env) && c.var.signingSecret
    ? `${cookiePath(realm)}/email-code`
    : undefined;
}

export const oauthRoutes = new Hono<AppEnv>();
// Only the two browser pages: /token and /jwks are machine endpoints (see oauth-token.ts) and answer an unknown realm in JSON.
oauthRoutes.use("/realms/:realm/oauth/authorize", withHtmlRealmScope);
oauthRoutes.use("/realms/:realm/oauth/login", withHtmlRealmScope);
oauthRoutes.use("/realms/:realm/oauth/mfa", withHtmlRealmScope);

/** An error the person must see, because we cannot safely send it back to the client. */
export function stop(
  c: Context<AppEnv>,
  status: 400 | 403 | 404 | 503,
  title: string,
  message: string,
  realm?: Realm,
  icon?: "warning" | "lock",
) {
  return renderPage(
    c,
    errorPage({ title, message, icon }),
    realm ? brandingOf(realm) : { displayName: "Authflared", logoUrl: null, accentColor: null },
    { status },
  );
}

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
): Promise<{ user: User; authTime: number } | null> {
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
  return { user: found.user, authTime: session.authTime };
}

oauthRoutes.get("/realms/:realm/oauth/authorize", async (c) => {
  const realm = c.var.realm;
  const query = c.req.query();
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
  if (realm.status !== "active")
    return refuse("realm_disabled", stop(c, 403, "Sign-in unavailable", "This realm is currently disabled.", realm));

  // 1. Who is asking, and where may we send the answer? Until both are proven, errors are shown here, never redirected.
  const client = query.client_id ? await c.var.repositories.clients.findByClientId(query.client_id) : null;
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

  // 4. Single sign-on: someone who already signed in to this realm in this browser goes straight back with a code.
  const codeRequest: CodeRequest = {
    redirectUri,
    scope,
    state: state ?? null,
    nonce: query.nonce?.slice(0, 512) ?? null,
    codeChallenge: challenge ?? null,
    codeChallengeMethod: challenge ? "S256" : null,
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
      realm,
      client,
      userId: existing.user.id,
      request: codeRequest,
      authTime: existing.authTime,
    });
  }
  if (prompts.includes("none"))
    return refuse(
      "login_required",
      redirectError(c, redirectUri, "login_required", "The user is not signed in.", state),
    );

  const token = await c.var.repositories.sessions.create({
    clientRef: client.id,
    redirectUri,
    scope,
    state: state ?? null,
    nonce: query.nonce?.slice(0, 512) ?? null,
    codeChallenge: challenge ?? null,
    codeChallengeMethod: challenge ? "S256" : null,
    loginHint: query.login_hint?.slice(0, 254) ?? null,
  });
  // The cookie and the hidden form field must match on the way back. A page on another site can make the browser send
  // the cookie but cannot read it, so it cannot forge a matching field.
  setCookie(c, COOKIE, token, {
    path: cookiePath(realm),
    httpOnly: true,
    sameSite: "Lax",
    secure: secure(c),
    maxAge: 10 * 60,
  });
  return renderPage(
    c,
    loginPage({
      action: `${cookiePath(realm)}/login`,
      session: token,
      clientName: client.name,
      email: query.login_hint,
      forgotPasswordUrl: forgotPasswordUrl(c, realm),
      emailCodeAction: emailCodeUrl(c, realm),
      providers: await providerLinks(c, realm),
    }),
    brandingOf(realm, client),
    { formTargets: [originOf(redirectUri)] },
  );
});

/**
 * Whose password this is, or why it was refused (for the log only: the page says the same thing every time). The attempt is
 * charged to the account BEFORE the password is checked, so parallel guesses share the same few attempts, and given back when
 * the password is right. Every path spends one password check, so timing does not reveal which emails exist.
 */
async function checkPassword(
  users: UserRepository,
  email: string,
  password: string,
): Promise<{ user: User } | { refused: string; userId?: string }> {
  const found = await users.findForLogin(email);
  const refuse = async (refused: string) => {
    await spendPasswordTime(password);
    return { refused, userId: found?.user.id };
  };
  if (!found) return refuse("unknown_user");
  const { user, passwordHash } = found;
  if (user.status !== "active") return refuse(`user_${user.status}`);
  if (!passwordHash) return refuse("no_password");
  if (!(await users.reserveAttempt(user.id, ACCOUNT_LOCKOUT.maxAttempts, ACCOUNT_LOCKOUT.seconds)))
    return refuse("account_locked");
  if (!(await verifyPassword(password, passwordHash))) return { refused: "wrong_password", userId: user.id };
  await users.releaseAttempt(user.id);
  return { user };
}

oauthRoutes.post("/realms/:realm/oauth/login", async (c) => {
  const realm = c.var.realm;
  // One event per sign-in attempt. `email` is what was typed, so a failed attempt shows who was being tried.
  const record = (
    outcome: "success" | "failure",
    reason: string | null,
    extra: { actorId?: string; actorEmail?: string; clientId?: string } = {},
  ) => c.var.record({ category: "authentication", type: "login", outcome, reason, ...extra });
  const expired = async (reason: string) => {
    await record("failure", reason);
    return stop(
      c,
      400,
      "Sign-in expired",
      "This sign-in link is no longer valid. Go back to the application and start again.",
      realm,
    );
  };
  if (realm.status !== "active") {
    await record("failure", "realm_disabled");
    return stop(c, 403, "Sign-in unavailable", "This realm is currently disabled.", realm);
  }

  // A form post from another origin is a forgery attempt, whatever it carries.
  const origin = c.req.header("origin");
  if (origin && origin !== new URL(c.req.url).origin) return expired("cross_origin");

  // Per client IP, before anything is looked up: the lockout protects one account, this slows one caller trying many.
  if (!(await withinLimit(c.env.LOGIN_LIMITER, `login:${clientIp(c)}`))) {
    await record("failure", "rate_limited");
    return renderTooManyRequests(c, brandingOf(realm));
  }

  const form = await c.req.parseBody();
  const token = typeof form.session === "string" ? form.session : "";
  if (!token || token !== getCookie(c, COOKIE)) return expired("session_mismatch");
  const session = await c.var.repositories.sessions.find(token);
  if (!session) return expired("session_expired");
  const client = await c.var.repositories.clients.get(session.clientRef);
  if (!client || client.status !== "enabled") return expired("client_unavailable");

  const email = (typeof form.email === "string" ? form.email : "").trim().toLowerCase();
  const password = typeof form.password === "string" ? form.password : "";
  const providers = await providerLinks(c, realm);
  const again = (error: string, status: 400 | 401 = 401) =>
    renderPage(
      c,
      loginPage({
        action: `${cookiePath(realm)}/login`,
        session: token,
        clientName: client.name,
        email,
        error,
        forgotPasswordUrl: forgotPasswordUrl(c, realm),
        emailCodeAction: emailCodeUrl(c, realm),
        providers,
      }),
      brandingOf(realm, client),
      { status, formTargets: [originOf(session.redirectUri)] },
    );
  if (!email || !password || password.length > 1024) {
    await record("failure", "missing_fields", { actorEmail: email, clientId: client.clientId });
    return again("Enter your email and password.", 400);
  }

  // Every failure says the same thing and takes the same time, so the page cannot be used to learn which emails exist.
  const checked = await checkPassword(c.var.repositories.users, email, password);
  if ("refused" in checked) {
    await record("failure", checked.refused, {
      actorId: checked.userId,
      actorEmail: email,
      clientId: client.clientId,
    });
    return again("Invalid email or password.");
  }
  const { user } = checked;

  // A second factor applies when the user has a confirmed one, or the realm requires everyone to have one. Until it is
  // satisfied no authorization code is issued, and the lockout counter is NOT reset by the password alone.
  const factor = await c.var.repositories.mfa.get(user.id);
  const enrolled = factor?.confirmedAt != null;
  if (enrolled || realm.requireMfa) {
    return beginSecondStep(c, { realm, client, session, token, user, enrolled, record });
  }

  return finishSignIn(c, { realm, client, session, token, user, record }, false);
});

export type Recorder = (
  outcome: "success" | "failure",
  reason: string | null,
  extra?: { actorId?: string; actorEmail?: string; clientId?: string },
) => Promise<void>;
export type SignInState = {
  realm: Realm;
  client: Client;
  session: LoginSession;
  token: string;
  user: User;
  record: Recorder;
};

/** What a one-time code is issued for, and where it goes: the parts of an authorization request the code has to remember. */
type CodeRequest = Pick<
  LoginSession,
  "redirectUri" | "scope" | "state" | "nonce" | "codeChallenge" | "codeChallengeMethod"
>;

/** Issues the one-time code for a person who is signed in and sends the browser back to the application with it. */
async function redirectWithCode(
  c: Context<AppEnv>,
  {
    realm,
    client,
    userId,
    request,
    authTime,
  }: { realm: Realm; client: Client; userId: string; request: CodeRequest; authTime: number },
) {
  const code = await c.var.repositories.codes.issue({
    clientRef: client.id,
    userId,
    redirectUri: request.redirectUri,
    scope: request.scope,
    nonce: request.nonce,
    codeChallenge: request.codeChallenge,
    codeChallengeMethod: request.codeChallengeMethod,
    authTime,
  });
  const target = new URL(request.redirectUri);
  target.searchParams.set("code", code);
  if (request.state) target.searchParams.set("state", request.state);
  target.searchParams.set("iss", issuerOf(c.req.url, realm.name));
  c.header("Cache-Control", "no-store");
  return c.redirect(target.toString(), 302);
}

/** The page for someone who is signed in but whose roles do not include one the application requires. */
function noAccess(c: Context<AppEnv>, realm: Realm, application: string) {
  return stop(
    c,
    403,
    "No access",
    `Your account doesn't have access to ${application}. Ask your administrator if you think it should.`,
    realm,
  );
}

/**
 * Everything is satisfied: start a single sign-on session, issue the one-time code, end the attempt, and send the browser back
 * to the application. `usedMfa` records whether a second factor was part of this sign-in, which later decides whether the
 * session may skip the sign-in page for a realm that requires one.
 */
export async function finishSignIn(
  c: Context<AppEnv>,
  { realm, client, session, token, user, record }: SignInState,
  usedMfa: boolean,
) {
  // The person proved who they are, but the application may be limited to some roles. Refuse before any session is started.
  if (!(await c.var.repositories.roles.mayUse(user.id, { clientRef: client.id }))) {
    await c.var.repositories.sessions.delete(token);
    deleteCookie(c, COOKIE, { path: cookiePath(realm) });
    await record("failure", "no_access", { actorId: user.id, actorEmail: user.email, clientId: client.clientId });
    return noAccess(c, realm, client.name);
  }
  await c.var.repositories.users.recordSuccessfulLogin(user.id);
  // A new session for every interactive sign-in, never a reused one: whatever session the browser held before is ended,
  // so a session id planted before sign-in cannot become the signed-in one.
  const previous = getSsoToken(c);
  if (previous) await c.var.repositories.ssoSessions.delete(previous);
  const authTime = Math.floor(Date.now() / 1000);
  const ssoToken = await c.var.repositories.ssoSessions.create(
    { userId: user.id, mfa: usedMfa },
    realm.sessionMaxLifetime,
    authTime,
  );
  setSsoCookie(c, realm, ssoToken);
  await c.var.repositories.sessions.delete(token); // one request, one sign-in
  deleteCookie(c, COOKIE, { path: cookiePath(realm) });
  await record("success", null, { actorId: user.id, actorEmail: user.email, clientId: client.clientId });
  return redirectWithCode(c, { realm, client, userId: user.id, request: session, authTime });
}

/** What the enrollment page shows for a secret: the setup key, the link, and a QR code of that link (made here, never by another host). */
function enrollment(realm: Realm, user: User, secret: Uint8Array) {
  const uri = otpauthUri({ issuer: realm.displayName, account: user.email, secret });
  return {
    setupKey: groups(base32Encode(secret)),
    otpauthUri: uri,
    qrSvg: qrSvg(uri, "QR code to add this account to your authenticator app"),
  };
}

const mfaAction = (realm: Realm) => `${cookiePath(realm)}/mfa`;
const groups = (text: string) => text.replace(/(.{4})(?=.)/g, "$1 ");

/** The password was right. Show the code page (or the enrollment page) and remember, on the server, who is waiting. */
export async function beginSecondStep(
  c: Context<AppEnv>,
  { realm, client, session, token, user, enrolled, record }: SignInState & { enrolled: boolean },
) {
  const key = c.var.signingSecret;
  const mfaEvent = (type: string, outcome: "success" | "failure", reason: string | null) =>
    c.var.record({
      category: "authentication",
      type,
      outcome,
      reason,
      actorId: user.id,
      actorEmail: user.email,
      clientId: client.clientId,
    });
  // Without the Worker secret a code can be neither checked nor enrolled. Fail closed: never skip the second factor.
  if (!key) {
    await c.var.repositories.sessions.delete(token);
    deleteCookie(c, COOKIE, { path: cookiePath(realm) });
    await mfaEvent("mfa.challenge", "failure", "not_configured");
    return stop(
      c,
      503,
      "Sign-in unavailable",
      "The second sign-in step can't be checked right now. Contact your administrator.",
      realm,
      "lock",
    );
  }
  if (!(await c.var.repositories.sessions.beginSecondStep(token, user.id, enrolled ? "challenge" : "enroll"))) {
    await record("failure", "session_expired");
    return stop(
      c,
      400,
      "Sign-in expired",
      "This sign-in link is no longer valid. Go back to the application and start again.",
      realm,
    );
  }
  const options = { formTargets: [originOf(session.redirectUri)] };
  if (enrolled) {
    await mfaEvent("mfa.challenge", "success", null);
    return renderPage(
      c,
      mfaChallengePage({ action: mfaAction(realm), session: token }),
      brandingOf(realm, client),
      options,
    );
  }
  const secret = generateTotpSecret() as Uint8Array<ArrayBuffer>;
  const started = await c.var.repositories.mfa.startEnrollment(
    user.id,
    await seal(key, MFA_TOTP_PURPOSE, secret, mfaAad(realm.id, user.id)),
  );
  if (!started) return refuseSecondStep(c, realm, token, "enroll_unavailable", mfaEvent);
  await mfaEvent("mfa.enroll_start", "success", null);
  return renderPage(
    c,
    mfaEnrollPage({ action: mfaAction(realm), session: token, ...enrollment(realm, user, secret) }),
    brandingOf(realm, client),
    options,
  );
}

/** Ends the attempt with a page that does not say why (the log does). */
async function refuseSecondStep(
  c: Context<AppEnv>,
  realm: Realm,
  token: string,
  reason: string,
  mfaEvent: (type: string, outcome: "success" | "failure", reason: string | null) => Promise<void>,
) {
  await c.var.repositories.sessions.delete(token);
  deleteCookie(c, COOKIE, { path: cookiePath(realm) });
  await mfaEvent("mfa.verify", "failure", reason);
  return stop(
    c,
    400,
    "Sign-in expired",
    "This sign-in link is no longer valid. Go back to the application and start again.",
    realm,
  );
}

oauthRoutes.post("/realms/:realm/oauth/mfa", async (c) => {
  const realm = c.var.realm;
  const record: Recorder = (outcome, reason, extra = {}) =>
    c.var.record({ category: "authentication", type: "login", outcome, reason, ...extra });
  const expired = async (reason: string, who: { actorId?: string; actorEmail?: string } = {}) => {
    await c.var.record({ category: "authentication", type: "mfa.verify", outcome: "failure", reason, ...who });
    return stop(
      c,
      400,
      "Sign-in expired",
      "This sign-in link is no longer valid. Go back to the application and start again.",
      realm,
    );
  };
  if (realm.status !== "active") return stop(c, 403, "Sign-in unavailable", "This realm is currently disabled.", realm);

  // Same forgery checks as the password step: the form must come from this origin and carry the token the cookie holds.
  const origin = c.req.header("origin");
  if (origin && origin !== new URL(c.req.url).origin) return expired("cross_origin");
  const form = await c.req.parseBody();
  const token = typeof form.session === "string" ? form.session : "";
  if (!token || token !== getCookie(c, COOKIE)) return expired("session_mismatch");
  const session = await c.var.repositories.sessions.find(token);
  if (!session) return expired("session_expired");
  const client = await c.var.repositories.clients.get(session.clientRef);
  if (!client || client.status !== "enabled") return expired("client_unavailable");

  // Who is signing in comes from the server-side session, set only after a correct password. The form cannot name a user.
  const now = Math.floor(Date.now() / 1000);
  if (!session.userId || !session.mfaStage || session.passwordVerifiedAt === null)
    return expired("password_step_skipped");
  if (now - session.passwordVerifiedAt > MFA_STEP_SECONDS) {
    await c.var.repositories.sessions.delete(token);
    deleteCookie(c, COOKIE, { path: cookiePath(realm) });
    return expired("mfa_timeout");
  }
  const waiting = await c.var.repositories.users.getForSecondStep(session.userId);
  const mfaEvent = (type: string, outcome: "success" | "failure", reason: string | null) =>
    c.var.record({
      category: "authentication",
      type,
      outcome,
      reason,
      actorId: waiting?.user.id,
      actorEmail: waiting?.user.email,
      clientId: client.clientId,
    });
  if (!waiting || waiting.user.status !== "active" || (waiting.lockedUntil && waiting.lockedUntil > now))
    return refuseSecondStep(c, realm, token, "user_unavailable", mfaEvent);
  const user = waiting.user;
  const key = c.var.signingSecret;
  if (!key) return refuseSecondStep(c, realm, token, "not_configured", mfaEvent);

  const kind = typeof form.kind === "string" ? form.kind : "";
  const submitted = typeof form.code === "string" ? form.code.trim() : "";
  const state: SignInState = { realm, client, session, token, user, record };
  const options = { formTargets: [originOf(session.redirectUri)] };
  const branding = brandingOf(realm, client);

  // Every code attempt is charged BEFORE the code is checked: once to this sign-in and once to the account (the same lockout as
  // wrong passwords). Charging after the check would let any number of parallel requests each be checked before the counters
  // moved. A success resets the account's count (finishSignIn); the attempt is over when either budget is used up.
  const endAttempt = async (reason: string) => {
    await c.var.repositories.sessions.delete(token);
    deleteCookie(c, COOKIE, { path: cookiePath(realm) });
    await mfaEvent("mfa.locked", "failure", reason);
    return stop(
      c,
      403,
      "Too many attempts",
      "Too many incorrect codes. Go back to the application and sign in again.",
      realm,
      "lock",
    );
  };
  const reserveAttempt = async (): Promise<number | Response> => {
    const attempt = await c.var.repositories.sessions.reserveMfaAttempt(token, MFA_MAX_FAILURES);
    if (attempt === null) return endAttempt("too_many_codes");
    if (!(await c.var.repositories.users.reserveAttempt(user.id, ACCOUNT_LOCKOUT.maxAttempts, ACCOUNT_LOCKOUT.seconds)))
      return endAttempt("account_locked");
    return attempt;
  };
  // A wrong code: already charged, so only log it, and end the attempt when this was the last one allowed.
  const wrong = async (attempt: number, reason: string, redo: (error: string) => Response | Promise<Response>) => {
    await mfaEvent("mfa.verify", "failure", reason);
    if (attempt >= MFA_MAX_FAILURES) return endAttempt("too_many_codes");
    return redo("That code didn't work. Check your authenticator app and try again.");
  };

  const sealedSecret = async () => {
    const factor = await c.var.repositories.mfa.get(user.id);
    return factor
      ? {
          factor,
          secret: await openSealed(key, MFA_TOTP_PURPOSE, factor.secret, mfaAad(realm.id, user.id)).catch(() => null),
        }
      : null;
  };

  if (session.mfaStage === "challenge" && (kind === "code" || kind === "recovery")) {
    const redo = (error: string) =>
      renderPage(c, mfaChallengePage({ action: mfaAction(realm), session: token, error }), branding, {
        ...options,
        status: 401,
      });
    const attempt = await reserveAttempt();
    if (typeof attempt !== "number") return attempt;
    if (kind === "recovery") {
      const normalized = normalizeRecoveryCode(submitted);
      if (
        !normalized ||
        !(await c.var.repositories.mfaRecovery.consume(user.id, await hashRecoveryCode(key, normalized)))
      )
        return wrong(attempt, "wrong_recovery_code", redo);
      await mfaEvent("mfa.recovery_used", "success", null);
      return finishSignIn(c, state, true);
    }
    const found = await sealedSecret();
    if (!found || !found.secret || found.factor.confirmedAt === null)
      return refuseSecondStep(c, realm, token, "no_factor", mfaEvent);
    const step = await matchTotp(found.secret, submitted, now, found.factor.lastUsedStep);
    // useStep is one conditional write, so two requests carrying the same code cannot both pass.
    if (step === null || !(await c.var.repositories.mfa.useStep(user.id, step)))
      return wrong(attempt, step === null ? "wrong_code" : "code_reused", redo);
    await mfaEvent("mfa.verify", "success", null);
    return finishSignIn(c, state, true);
  }

  if (session.mfaStage === "enroll" && kind === "enroll") {
    const attempt = await reserveAttempt();
    if (typeof attempt !== "number") return attempt;
    const found = await sealedSecret();
    if (!found || !found.secret || found.factor.confirmedAt !== null)
      return refuseSecondStep(c, realm, token, "no_pending_factor", mfaEvent);
    const redo = (error: string) =>
      renderPage(
        c,
        mfaEnrollPage({ action: mfaAction(realm), session: token, ...enrollment(realm, user, found.secret!), error }),
        branding,
        { ...options, status: 401 },
      );
    const step = await matchTotp(found.secret, submitted, now, 0);
    if (step === null || !(await c.var.repositories.mfa.useStep(user.id, step)))
      return wrong(attempt, "wrong_enroll_code", redo);
    // The factor is confirmed. If the recovery codes cannot be stored, undo the confirmation so the person starts over cleanly
    // instead of ending up enrolled with codes they were never shown.
    const codes = generateRecoveryCodes();
    try {
      await c.var.repositories.mfaRecovery.replaceAll(
        user.id,
        await Promise.all(codes.map((code) => hashRecoveryCode(key, normalizeRecoveryCode(code)!))),
      );
      await c.var.repositories.users.setMfaEnrolled(user.id, true);
      await c.var.repositories.sessions.setStage(token, "recovery");
    } catch (error) {
      console.error("MFA enrollment could not be completed", error instanceof Error ? error.message : error);
      await c.var.repositories.mfa.remove(user.id).catch(() => undefined);
      await c.var.repositories.mfaRecovery.removeAll(user.id).catch(() => undefined);
      return refuseSecondStep(c, realm, token, "enroll_failed", mfaEvent);
    }
    await mfaEvent("mfa.enroll", "success", null);
    return renderPage(c, recoveryCodesPage({ action: mfaAction(realm), session: token, codes }), branding, options);
  }

  if (session.mfaStage === "recovery" && kind === "continue") return finishSignIn(c, state, true);

  return expired("wrong_step", { actorId: user.id, actorEmail: user.email });
});
