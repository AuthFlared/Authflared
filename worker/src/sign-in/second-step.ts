import type { Context } from "hono";
import type { AppEnv } from "../app";
import { qrSvg } from "../lib/qr";
import { open, seal } from "../lib/seal";
import { base32Encode, generateTotpSecret, otpauthUri } from "../lib/totp";
import type { Realm } from "../schemas/realm";
import type { User } from "../schemas/user";
import { mfaChallengePage, mfaEnrollPage } from "../views/pages";
import { brandingOf } from "../views/realm-branding";
import { renderPage } from "../views/respond";
import { cookiePath, endAttempt } from "./attempt";
import { finishSignIn, type SignInState } from "./finish";
import { expiredPage, originOf, stop } from "./pages";

// The second step of a sign-in: when it applies, and how it starts. Checking the code is routes/oauth-mfa.ts.

const MFA_TOTP_PURPOSE = "authflared-mfa-totp-v1";
/** What the sealed TOTP secret is bound to, so a row copied to another user or realm will not open. */
const mfaAad = (realmId: string, userId: string) => `${realmId}:${userId}`;
/** Seals a new authenticator secret for this person. */
const sealTotp = (key: string, realm: Realm, user: User, secret: Uint8Array<ArrayBuffer>) =>
  seal(key, MFA_TOTP_PURPOSE, secret, mfaAad(realm.id, user.id));

/** The person's authenticator, with its secret opened (null when it cannot be). Null when they have none. */
export async function openFactor(c: Context<AppEnv>, key: string, user: User) {
  const factor = await c.var.repositories.mfa.get(user.id);
  if (!factor) return null;
  const aad = mfaAad(c.var.realm.id, user.id);
  return { factor, secret: await open(key, MFA_TOTP_PURPOSE, factor.secret, aad).catch(() => null) };
}

/**
 * What happens after any first factor (a password, an emailed code, an identity provider) has been accepted. A second one
 * applies when the person has a confirmed authenticator, or the realm requires everyone to have one. Until it is satisfied no
 * authorization code is issued, and the lockout counter is not reset.
 */
export async function continueSignIn(c: Context<AppEnv>, state: SignInState) {
  const factor = await c.var.repositories.mfa.get(state.user.id);
  const enrolled = factor?.confirmedAt != null;
  if (enrolled || c.var.realm.requireMfa) return beginSecondStep(c, { ...state, enrolled });
  return finishSignIn(c, state, false);
}

/** What the enrollment page shows for a secret: the setup key, the link, and a QR code of that link (made here, never by another host). */
export function enrollment(realm: Realm, user: User, secret: Uint8Array) {
  const uri = otpauthUri({ issuer: realm.displayName, account: user.email, secret });
  return {
    setupKey: groups(base32Encode(secret)),
    otpauthUri: uri,
    qrSvg: qrSvg(uri, "QR code to add this account to your authenticator app"),
  };
}

export const mfaAction = (realm: Realm) => `${cookiePath(realm)}/mfa`;
const groups = (text: string) => text.replace(/(.{4})(?=.)/g, "$1 ");

/** The password was right. Show the code page (or the enrollment page) and remember, on the server, who is waiting. */
async function beginSecondStep(
  c: Context<AppEnv>,
  { client, session, token, user, enrolled, record }: SignInState & { enrolled: boolean },
) {
  const realm = c.var.realm;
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
    await endAttempt(c, token);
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
    return expiredPage(c);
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
  const started = await c.var.repositories.mfa.startEnrollment(user.id, await sealTotp(key, realm, user, secret));
  if (!started) return refuseSecondStep(c, token, "enroll_unavailable", mfaEvent);
  await mfaEvent("mfa.enroll_start", "success", null);
  return renderPage(
    c,
    mfaEnrollPage({ action: mfaAction(realm), session: token, ...enrollment(realm, user, secret) }),
    brandingOf(realm, client),
    options,
  );
}

/** Ends the attempt with a page that does not say why (the log does). */
export async function refuseSecondStep(
  c: Context<AppEnv>,
  token: string,
  reason: string,
  mfaEvent: (type: string, outcome: "success" | "failure", reason: string | null) => Promise<void>,
) {
  await endAttempt(c, token);
  await mfaEvent("mfa.verify", "failure", reason);
  return expiredPage(c);
}
