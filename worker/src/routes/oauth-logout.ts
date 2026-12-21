import { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../app";
import { verifyJwt } from "../lib/jwt";
import { issuerOf } from "../lib/issuer";
import { clearSsoCookie, getSsoToken } from "../lib/sso-cookie";
import { withHtmlRealmScope } from "../middleware/repositories";
import type { Client } from "../schemas/client";
import { signOutPage, signedOutPage } from "../views/pages";
import { renderPage } from "../views/respond";
import { brandingOf } from "../views/realm-branding";

// RP-initiated logout (OpenID Connect RP-Initiated Logout 1.0): the address an application sends people to when they sign
// out of it, to end their single sign-on session too.
//   GET  /realms/{realm}/oauth/logout   signs out at once if the request proves who is asking (a valid id_token_hint);
//                                       otherwise asks first, so a link on another site cannot sign people out
//   POST /realms/{realm}/oauth/logout   signs out; the request must come from this site
// Signing out ends this browser's session, and every refresh token the person holds in the realm, so the access tokens
// tied to them stop being accepted by anything that checks `sid` (the admin API does).

export const oauthLogoutRoutes = new Hono<AppEnv>();
oauthLogoutRoutes.use("/realms/:realm/oauth/logout", withHtmlRealmScope);

const param = (value: unknown) => (typeof value === "string" && value.length <= 4096 ? value : undefined);

/**
 * The client an ID token was issued to, if the token is one this realm signed. Expiry is deliberately not checked: the usual
 * moment to sign out is long after the ID token expired. Access tokens (`typ: at+jwt`) are not accepted as a hint.
 */
async function hintedClient(c: Context<AppEnv>, hint: string | undefined): Promise<Client | null> {
  const secret = c.var.signingSecret;
  if (!hint || !secret) return null;
  const realm = c.var.realm;
  for (const key of await c.var.repositories.keys.publicKeys(secret)) {
    const verified = await verifyJwt(hint, key);
    if (!verified) continue;
    const { iss, aud } = verified.payload;
    if (verified.header.typ === "at+jwt" || iss !== issuerOf(c.req.url, realm.name) || typeof aud !== "string")
      return null;
    const client = await c.var.repositories.clients.findByClientId(aud);
    return client && client.status === "enabled" ? client : null;
  }
  return null;
}

/** Ends this browser's session and the person's refresh tokens, and answers with where to go next. */
async function signOut(c: Context<AppEnv>, params: { hint?: string; redirect?: string; state?: string }) {
  const realm = c.var.realm;
  const token = getSsoToken(c);
  const userId = token ? await c.var.repositories.ssoSessions.end(token) : null;
  clearSsoCookie(c, realm);
  if (userId) {
    await c.var.repositories.refreshTokens.revokeAllForUser(userId);
    const user = await c.var.repositories.users.get(userId);
    await c.var.record({
      category: "authentication",
      type: "logout",
      outcome: "success",
      reason: "sso",
      actorId: userId,
      actorEmail: user?.email,
    });
  }

  // Back to the application only when it proved who it is and the address is one of its registered redirect addresses.
  const client = await hintedClient(c, params.hint);
  c.header("Cache-Control", "no-store");
  if (client && params.redirect && client.redirectUris.includes(params.redirect)) {
    const target = new URL(params.redirect);
    if (params.state) target.searchParams.set("state", params.state);
    return c.redirect(target.toString(), 302);
  }
  return renderPage(c, signedOutPage(), brandingOf(realm, client ?? undefined));
}

oauthLogoutRoutes.get("/realms/:realm/oauth/logout", async (c) => {
  const query = c.req.query();
  const hint = param(query.id_token_hint);
  const redirect = param(query.post_logout_redirect_uri);
  const state = param(query.state)?.slice(0, 2048);
  if (await hintedClient(c, hint)) return signOut(c, { hint, redirect, state });
  return renderPage(c, signOutPage({ action: `/realms/${c.var.realm.name}/oauth/logout` }), brandingOf(c.var.realm));
});

oauthLogoutRoutes.post("/realms/:realm/oauth/logout", async (c) => {
  // A form post from another origin is a forgery attempt. Unlike sign-in, a missing Origin is refused too.
  if (c.req.header("origin") !== new URL(c.req.url).origin)
    return renderPage(c, signedOutPage(), brandingOf(c.var.realm), { status: 403 });
  const form = await c.req.parseBody();
  return signOut(c, {
    hint: param(form.id_token_hint),
    redirect: param(form.post_logout_redirect_uri),
    state: param(form.state),
  });
});
