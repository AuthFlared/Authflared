import { Hono } from "hono";
import { deleteCookie, getCookie } from "hono/cookie";
import type { Context } from "hono";
import type { AppEnv } from "../app";
import { callbackPath } from "../domain/identity-provider-rules";
import { MASTER_REALM } from "../domain/admin";
import { IDP_SECRET_PURPOSE, idpSecretAad } from "../lib/idp-secret";
import {
  authorizationUrl,
  discover,
  exchangeCode,
  hashState,
  newPkce,
  OidcError,
  verifyIdToken,
  type FederatedProfile,
} from "../lib/oidc-client";
import { randomToken } from "../lib/secret";
import { open, text } from "../lib/seal";
import { FederatedIdentityTakenError, type ProviderForSignIn } from "../repositories/identity-providers";
import { UserExistsError } from "../repositories/users";
import type { Realm } from "../schemas/realm";
import type { User } from "../schemas/user";
import { COOKIE, beginSecondStep, cookiePath, finishSignIn, stop, type Recorder } from "./oauth";

// Signing in through an external OpenID Connect provider (an "identity provider" in the admin console).
//   GET /realms/{realm}/oauth/idp/login/{alias}  sends the browser to the provider (a link on the sign-in page)
//   GET /realms/{realm}/oauth/idp/callback       where the provider sends it back, with a code
// The trip is bound to the sign-in attempt already in progress (its cookie), the `state` is single-use, and the ID token is
// fully verified before anyone is looked up. After that the sign-in joins the password flow: the same second-step rule applies
// and the same code is issued to the application.

export const oauthIdpRoutes = new Hono<AppEnv>();

const MAX_PARAM = 2048;
const expiredPage = (c: Context<AppEnv>, realm: Realm) =>
  stop(
    c,
    400,
    "Sign-in expired",
    "This sign-in link is no longer valid. Go back to the application and start again.",
    realm,
  );
const failedPage = (c: Context<AppEnv>, realm: Realm) =>
  stop(
    c,
    400,
    "Sign-in failed",
    "We couldn't sign you in with that account. Go back to the application and try again, or use another way to sign in.",
    realm,
  );
const unavailablePage = (c: Context<AppEnv>, realm: Realm) =>
  stop(
    c,
    503,
    "Sign-in unavailable",
    "Signing in with that account isn't available right now. Try another way to sign in.",
    realm,
    "lock",
  );

/** One audit event per attempt. The reason says why it failed and, on success, which provider was used. */
const recorderFor =
  (c: Context<AppEnv>, alias: string | null) =>
  (
    outcome: "success" | "failure",
    reason: string | null,
    extra: { actorId?: string; actorEmail?: string; clientId?: string } = {},
  ) =>
    c.var.record({
      category: "authentication",
      type: "login",
      outcome,
      reason: reason ?? (alias ? `idp:${alias}` : null),
      ...extra,
    });

const redirectUriOf = (c: Context<AppEnv>, realm: Realm) => new URL(callbackPath(realm.name), c.req.url).toString();

oauthIdpRoutes.get("/realms/:realm/oauth/idp/login/:alias", async (c) => {
  const realm = c.var.realm;
  const alias = c.req.param("alias");
  const record = recorderFor(c, alias);
  const token = getCookie(c, COOKIE);
  const session = token ? await c.var.repositories.sessions.find(token) : null;
  if (!token || !session) {
    await record("failure", "idp_session_expired");
    return expiredPage(c, realm);
  }
  const client = await c.var.repositories.clients.get(session.clientRef);
  const provider = await c.var.repositories.identityProviders.forSignIn(alias);
  const key = c.var.signingSecret;
  if (
    realm.status !== "active" ||
    !client ||
    client.status !== "enabled" ||
    !provider ||
    provider.status !== "enabled" ||
    realm.name === MASTER_REALM
  ) {
    await record("failure", "idp_unavailable", { clientId: client?.clientId });
    return unavailablePage(c, realm);
  }
  if (!key) {
    await record("failure", "idp_not_configured", { clientId: client.clientId });
    return unavailablePage(c, realm);
  }
  let location: string;
  try {
    const meta = await discover(provider.issuer);
    const { verifier, challenge } = await newPkce();
    const state = randomToken(32);
    const nonce = randomToken(32);
    if (
      !(await c.var.repositories.sessions.beginIdpTrip(token, {
        idpId: provider.id,
        stateHash: await hashState(state),
        nonce,
        verifier,
      }))
    )
      return expiredPage(c, realm);
    location = authorizationUrl(meta, {
      clientId: provider.clientId,
      redirectUri: redirectUriOf(c, realm),
      scopes: provider.scopes,
      state,
      nonce,
      challenge,
      loginHint: session.loginHint,
    });
  } catch (error) {
    if (!(error instanceof OidcError)) throw error;
    await record("failure", error.code, { clientId: client.clientId });
    return unavailablePage(c, realm);
  }
  c.header("Cache-Control", "no-store");
  return c.redirect(location, 302);
});

/** Who this provider account is, in this realm: an existing link, a person with the same verified email, or (when allowed) a new person. */
async function resolveUser(
  c: Context<AppEnv>,
  provider: ProviderForSignIn,
  profile: FederatedProfile,
): Promise<{ user: User } | { refused: string; user?: User }> {
  const { users, identityProviders } = c.var.repositories;
  const now = Math.floor(Date.now() / 1000);
  const usable = (found: { user: User; lockedUntil: number | null }) =>
    found.user.status === "active" && !(found.lockedUntil && found.lockedUntil > now);

  const linkedId = await identityProviders.linkedUser(provider.id, profile.subject);
  if (linkedId) {
    const found = await users.getForSecondStep(linkedId);
    if (!found) return { refused: "linked_user_missing" };
    return usable(found)
      ? { user: found.user }
      : { refused: `user_${found.user.status === "active" ? "locked" : found.user.status}`, user: found.user };
  }

  const existing = await users.findForLogin(profile.email);
  if (existing) {
    if (!usable(existing))
      return {
        refused: `user_${existing.user.status === "active" ? "locked" : existing.user.status}`,
        user: existing.user,
      };
    // Someone could register an address they do not own and set a password on it. Joining that account to the real owner's
    // provider account would hand the owner's session to whoever knows the password. Link only an address that was confirmed,
    // or one with no password at all.
    if (!existing.user.emailVerified && existing.passwordHash)
      return { refused: "email_not_verified_locally", user: existing.user };
    if (await identityProviders.hasLink(provider.id, existing.user.id))
      return { refused: "already_linked_to_another_account", user: existing.user };
    await identityProviders.link(provider.id, profile.subject, existing.user.id);
    return { user: existing.user };
  }

  if (!provider.allowSignUp) return { refused: "no_account" };
  const created = await users.create({
    email: profile.email,
    displayName: profile.name ?? undefined,
    emailVerified: true,
    status: "active",
  });
  await identityProviders.link(provider.id, profile.subject, created.id);
  return { user: created };
}

oauthIdpRoutes.get("/realms/:realm/oauth/idp/callback", async (c) => {
  const realm = c.var.realm;
  const token = getCookie(c, COOKIE);
  const state = c.req.query("state");
  const code = c.req.query("code");
  // The trip is taken back first and exactly once, whatever the provider said: a replayed or forged callback finds nothing.
  const trip =
    token && state && state.length <= MAX_PARAM
      ? await c.var.repositories.sessions.consumeIdpTrip(token, await hashState(state))
      : null;
  if (!token || !trip) {
    await recorderFor(c, null)("failure", "idp_state_mismatch");
    return expiredPage(c, realm);
  }
  const session = await c.var.repositories.sessions.find(token);
  const provider = await c.var.repositories.identityProviders.forSignInById(trip.idpId);
  const client = session ? await c.var.repositories.clients.get(session.clientRef) : null;
  const record: Recorder = recorderFor(c, provider?.alias ?? null);
  const key = c.var.signingSecret;
  if (!session || !provider || !client) {
    await record("failure", "idp_session_expired");
    return expiredPage(c, realm);
  }
  const fail = async (reason: string, extra: { actorId?: string; actorEmail?: string } = {}) => {
    // A failed provider sign-in ends the attempt: nothing is left in the session for a second try with the same state.
    await c.var.repositories.sessions.delete(token);
    deleteCookie(c, COOKIE, { path: cookiePath(realm) });
    await record("failure", reason, { clientId: client.clientId, ...extra });
    return failedPage(c, realm);
  };
  if (
    realm.status !== "active" ||
    client.status !== "enabled" ||
    provider.status !== "enabled" ||
    realm.name === MASTER_REALM ||
    !key
  )
    return fail("idp_unavailable");
  if (c.req.query("error") || !code || code.length > MAX_PARAM)
    return fail(`idp_${c.req.query("error") ? "denied" : "no_code"}`);

  let profile: FederatedProfile;
  try {
    const clientSecret = text(
      await open(key, IDP_SECRET_PURPOSE, provider.secret, idpSecretAad(realm.id, provider.alias)),
    );
    const meta = await discover(provider.issuer);
    const idToken = await exchangeCode(meta, {
      code,
      verifier: trip.verifier,
      clientId: provider.clientId,
      clientSecret,
      redirectUri: redirectUriOf(c, realm),
    });
    profile = await verifyIdToken(idToken, meta, { clientId: provider.clientId, nonce: trip.nonce });
  } catch (error) {
    return fail(error instanceof OidcError ? error.code : "idp_secret_unreadable");
  }

  let resolved: Awaited<ReturnType<typeof resolveUser>>;
  try {
    resolved = await resolveUser(c, provider, profile);
  } catch (error) {
    // Two sign-ins created or linked the same person at the same moment: the second one simply starts again.
    if (error instanceof FederatedIdentityTakenError || error instanceof UserExistsError)
      return fail("idp_conflict", { actorEmail: profile.email });
    throw error;
  }
  if ("refused" in resolved) return fail(resolved.refused, { actorId: resolved.user?.id, actorEmail: profile.email });

  const { user } = resolved;
  const state2 = { realm, client, session, token, user, record };
  // The same second-step rule as a password sign-in: a confirmed factor, or a realm that requires one. A federated sign-in
  // does not get to skip it.
  const factor = await c.var.repositories.mfa.get(user.id);
  const enrolled = factor?.confirmedAt != null;
  if (enrolled || realm.requireMfa) return beginSecondStep(c, { ...state2, enrolled });
  return finishSignIn(c, state2, false);
});
