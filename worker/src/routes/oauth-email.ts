import { z } from "@hono/zod-openapi";
import { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../app";
import { ACCOUNT_LOCKOUT } from "../domain/lockout";
import {
  EMAIL_CODE_MAX_FAILURES,
  EMAIL_CODE_MAX_SENDS,
  EMAIL_CODE_RESEND_SECONDS,
  EMAIL_CODE_TTL_SECONDS,
  generateEmailCode,
  hashEmailCode,
  normalizeEmailCode,
} from "../lib/email-code";
import { mailerConfigured, sendMail } from "../lib/mailer";
import { afterResponse } from "../lib/after-response";
import { clientIp, withinLimit } from "../lib/rate-limit";
import { timingSafeEqual } from "../lib/secret";
import type { Realm } from "../schemas/realm";
import { emailCodePage, errorPage } from "../views/pages";
import { brandingOf } from "../views/realm-branding";
import { renderPage, renderTooManyRequests } from "../views/respond";
import { cookiePath, readAttempt, type Attempt } from "../sign-in/attempt";
import type { Recorder } from "../sign-in/finish";
import { expiredPage, originOf, realmDisabledPage, showLoginPage, stop } from "../sign-in/pages";
import { continueSignIn } from "../sign-in/second-step";

// Sign in with an emailed one-time code. It is a first factor like the password: a person with an authenticator (or in a realm
// that requires one) still goes through the second step afterwards.
//   POST /realms/{realm}/oauth/email-code          emails a code (also the "send a new code" button), then shows the code page
//   POST /realms/{realm}/oauth/email-code/verify   checks the code, then continues exactly as after a correct password
// Both need the same login session as the password form (cookie + hidden field), and neither says whether an address has an account.

export const emailCodeRoutes = new Hono<AppEnv>();

const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const nowSeconds = () => Math.floor(Date.now() / 1000);

type Gate = Attempt & { realm: Realm; secret: string };

/** Everything both endpoints check first. A Response means "stop here". */
async function gate(c: Context<AppEnv>, type: string): Promise<Gate | Response> {
  const realm = c.var.realm;
  const fail = async (reason: string, response: Response) => {
    await c.var.record({ category: "authentication", type, outcome: "failure", reason });
    return response;
  };
  if (realm.status !== "active") return fail("realm_disabled", realmDisabledPage(c));
  const secret = c.var.signingSecret;
  if (!realm.loginMethods.includes("email_otp") || !mailerConfigured(c.env) || !secret)
    return fail(
      "not_available",
      stop(c, 404, "Not available", "Signing in with an email code isn't set up here.", realm),
    );
  const attempt = await readAttempt(c);
  if ("refused" in attempt) return fail("session_expired", expiredPage(c));
  return { ...attempt, realm, secret };
}

const loginAgain = (c: Context<AppEnv>, g: Gate, email: string, error: string) =>
  showLoginPage(
    c,
    { client: g.client, token: g.token, redirectUri: g.session.redirectUri },
    { email, error, status: 400 },
  );

const codePage = (
  c: Context<AppEnv>,
  g: Gate,
  email: string,
  extra: { error?: string; notice?: string } = {},
  status: 200 | 400 = 200,
) =>
  renderPage(
    c,
    emailCodePage({
      action: `${cookiePath(g.realm)}/email-code/verify`,
      resendAction: `${cookiePath(g.realm)}/email-code`,
      session: g.token,
      email,
      ...extra,
    }),
    brandingOf(g.realm, g.client),
    { status, formTargets: [originOf(g.session.redirectUri)] },
  );

emailCodeRoutes.post("/realms/:realm/oauth/email-code", async (c) => {
  const g = await gate(c, "email_code.send");
  if (g instanceof Response) return g;
  const { realm, client, token, secret } = g;

  const typed = typeof g.form.email === "string" ? g.form.email : "";
  const parsed = Email.safeParse(typed);
  if (!parsed.success) return loginAgain(c, g, typed.slice(0, 254), "Enter a valid email address.");
  const email = parsed.data;

  const record = (outcome: "success" | "failure", reason: string | null, who: { id?: string } = {}) =>
    c.var.record({
      category: "authentication",
      type: "email_code.send",
      outcome,
      reason,
      actorId: who.id ?? null,
      actorEmail: email,
      clientId: client.clientId,
    });

  // Per client IP and per address, before anything is looked up, so the answer says nothing about any account and an inbox
  // cannot be flooded from many sign-in attempts.
  const keys = [`email-code-ip:${clientIp(c)}`, `email-code:${realm.id}:${email}`];
  if (!(await withinLimit(c.env.FORGOT_PASSWORD_LIMITER, ...keys))) {
    await record("failure", "rate_limited");
    return renderTooManyRequests(c, brandingOf(realm, client));
  }

  const used = await c.var.repositories.emailCodes.usage(token);
  if (used && used.sends >= EMAIL_CODE_MAX_SENDS) {
    await record("failure", "send_limit");
    return renderPage(
      c,
      errorPage({
        title: "Too many codes",
        message: "That's the most codes we can send for one sign-in. Go back to the application and start again.",
      }),
      brandingOf(realm, client),
      { status: 429 },
    );
  }
  if (used && nowSeconds() - used.lastSentAt < EMAIL_CODE_RESEND_SECONDS)
    return codePage(c, g, email, {
      notice: "A code was sent a moment ago. Give it a minute to arrive, then ask for a new one.",
    });

  const found = await c.var.repositories.users.findForLogin(email);
  const eligible =
    !!found && found.user.status === "active" && !(found.lockedUntil && found.lockedUntil > nowSeconds());
  const code = generateEmailCode();
  const issued = await c.var.repositories.emailCodes.issue({
    token,
    email,
    userId: eligible ? found.user.id : null,
    codeHash: await hashEmailCode(secret, realm.id, token, code),
    ttlSeconds: EMAIL_CODE_TTL_SECONDS,
    resendAfterSeconds: EMAIL_CODE_RESEND_SECONDS,
    maxSends: EMAIL_CODE_MAX_SENDS,
  });
  if (issued !== "sent")
    return codePage(c, g, email, {
      notice: "A code was sent a moment ago. Give it a minute to arrive, then ask for a new one.",
    });

  if (!eligible)
    await record(
      "failure",
      !found ? "unknown_user" : found.user.status !== "active" ? `user_${found.user.status}` : "account_locked",
      { id: found?.user.id },
    );
  else {
    const user = found.user;
    await afterResponse(c, async () => {
      const sent = await sendMail(c.env, {
        to: user.email,
        fromName: realm.displayName,
        subject: `${code} is your ${realm.displayName} sign-in code`,
        text: [
          `Hello ${user.displayName},`,
          "",
          `Your ${realm.displayName} sign-in code is:`,
          "",
          code,
          "",
          "It works once and expires in 10 minutes. If you did not ask to sign in, you can ignore this email: nobody can sign in without the code.",
          "",
        ].join("\n"),
      });
      await record(sent ? "success" : "failure", sent ? null : "mail_failed", { id: user.id });
    });
  }
  return codePage(c, g, email);
});

emailCodeRoutes.post("/realms/:realm/oauth/email-code/verify", async (c) => {
  const g = await gate(c, "login");
  if (g instanceof Response) return g;
  const { realm, client, session, token, secret } = g;

  const record: Recorder = (outcome, reason, extra = {}) =>
    c.var.record({
      category: "authentication",
      type: "login",
      outcome,
      reason,
      details: { method: "email_code" },
      clientId: client.clientId,
      ...extra,
    });

  const code = normalizeEmailCode(typeof g.form.code === "string" ? g.form.code.slice(0, 32) : "");
  const wrong = "That code is wrong or has expired. Check the latest email, or ask for a new code.";
  if (!code) return codePage(c, g, "your email address", { error: "Enter the 6-digit code from the email." }, 400);

  // Charge the guess first (one statement), so parallel guesses share the few attempts. No row means no live code at all.
  const row = await c.var.repositories.emailCodes.reserveGuess(token, EMAIL_CODE_MAX_FAILURES);
  const email = row?.email ?? "your email address";
  if (!row) {
    await record("failure", "no_live_code");
    return codePage(c, g, email, { error: wrong }, 400);
  }
  // Charge the account too. The guesses above belong to this one sign-in, and anyone can start another: without this, a
  // six-digit code could be guessed at for as long as they kept asking for new ones.
  const { users } = c.var.repositories;
  if (row.userId && !(await users.reserveAttempt(row.userId, ACCOUNT_LOCKOUT.maxAttempts, ACCOUNT_LOCKOUT.seconds))) {
    await record("failure", "account_locked", { actorId: row.userId, actorEmail: row.email });
    return codePage(c, g, email, { error: wrong }, 400);
  }
  // Always hash and compare, even when nobody was sent a code, so every address takes the same time.
  const given = await hashEmailCode(secret, realm.id, token, code);
  const matches = timingSafeEqual(given, row.codeHash) && row.userId !== null;
  const spent = matches && (await c.var.repositories.emailCodes.consume(token, given));
  if (!spent || !row.userId) {
    await record("failure", row.userId ? "wrong_code" : "unknown_user", {
      actorId: row.userId ?? undefined,
      actorEmail: row.email,
    });
    return codePage(c, g, email, { error: wrong }, 400);
  }

  await users.releaseAttempt(row.userId);

  // The code was right, but the account may have been disabled since it was sent.
  const found = await users.getForSecondStep(row.userId);
  if (!found || found.user.status !== "active") {
    await record("failure", "user_unavailable", { actorId: row.userId, actorEmail: row.email });
    return codePage(c, g, email, { error: wrong }, 400);
  }

  return continueSignIn(c, { client, session, token, user: found.user, record });
});
