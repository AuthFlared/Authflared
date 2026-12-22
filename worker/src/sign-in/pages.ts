import type { Context } from "hono";
import type { AppEnv } from "../app";
import { mailerConfigured } from "../lib/mailer";
import type { Client } from "../schemas/client";
import type { Realm } from "../schemas/realm";
import { errorPage, loginPage } from "../views/pages";
import { providerBrand } from "../views/provider-brands";
import { brandingOf } from "../views/realm-branding";
import { renderPage } from "../views/respond";
import { cookiePath } from "./attempt";

// The pages every way of signing in shares: the sign-in form itself, and the ones that end an attempt.

/** What the page's form-action policy must allow for a redirect: the origin of a web URL, or the scheme of an app link (`com.example.app:`). */
export function originOf(uri: string) {
  const url = new URL(uri);
  return url.origin === "null" ? url.protocol : url.origin;
}
/** The "Sign in with ..." buttons: one plain link per enabled identity provider. Links, not forms, so the page's form-action policy never has to name a provider. */
async function providerLinks(c: Context<AppEnv>, realm: Realm) {
  return (await c.var.repositories.identityProviders.enabled()).map((provider) => ({
    label: provider.displayName,
    brand: providerBrand(provider.issuer),
    href: `/realms/${realm.name}/oauth/idp/login/${provider.alias}`,
  }));
}
/** The "Forgot your password?" link, offered only when this deployment can actually email one. */
function forgotPasswordUrl(c: Context<AppEnv>, realm: Realm) {
  return mailerConfigured(c.env) ? `/realms/${realm.name}/forgot-password` : undefined;
}

/** The "Email me a sign-in code" button: offered when the realm turned it on and this deployment can both email a code and key its hash. */
function emailCodeUrl(c: Context<AppEnv>, realm: Realm) {
  return realm.loginMethods.includes("email_otp") && mailerConfigured(c.env) && c.var.signingSecret
    ? `${cookiePath(realm)}/email-code`
    : undefined;
}

/** The sign-in form for an attempt, empty or shown again with what went wrong. */
export async function showLoginPage(
  c: Context<AppEnv>,
  attempt: { client: Client; token: string; redirectUri: string },
  shown: { email?: string; error?: string; status?: 200 | 400 | 401 } = {},
) {
  const realm = c.var.realm;
  return renderPage(
    c,
    loginPage({
      action: `${cookiePath(realm)}/login`,
      session: attempt.token,
      clientName: attempt.client.name,
      email: shown.email,
      error: shown.error,
      forgotPasswordUrl: forgotPasswordUrl(c, realm),
      emailCodeAction: emailCodeUrl(c, realm),
      providers: await providerLinks(c, realm),
    }),
    brandingOf(realm, attempt.client),
    { status: shown.status, formTargets: [originOf(attempt.redirectUri)] },
  );
}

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

export const expiredPage = (c: Context<AppEnv>) =>
  stop(
    c,
    400,
    "Sign-in expired",
    "This sign-in link is no longer valid. Go back to the application and start again.",
    c.var.realm,
  );

export const realmDisabledPage = (c: Context<AppEnv>) =>
  stop(c, 403, "Sign-in unavailable", "This realm is currently disabled.", c.var.realm);

/** The page for someone who is signed in but whose roles do not include one the application requires. */
export function noAccess(c: Context<AppEnv>, realm: Realm, application: string) {
  return stop(
    c,
    403,
    "No access",
    `Your account doesn't have access to ${application}. Ask your administrator if you think it should.`,
    realm,
  );
}
