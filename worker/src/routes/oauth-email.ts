import { z } from "@hono/zod-openapi";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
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
import { clientIp, withinLimit } from "../lib/rate-limit";
import { timingSafeEqual } from "../lib/secret";
import type { Client } from "../schemas/client";
import type { LoginSession } from "../repositories/login-sessions";
import type { Realm } from "../schemas/realm";
import { emailCodePage, errorPage, loginPage } from "../views/pages";
import { brandingOf } from "../views/realm-branding";
import { renderPage, renderTooManyRequests } from "../views/respond";
import {
  COOKIE,
  beginSecondStep,
  cookiePath,
  emailCodeUrl,
  finishSignIn,
  forgotPasswordUrl,
  originOf,
  providerLinks,
  stop,
  type Recorder,
} from "./oauth";

// Sign in with an emailed one-time code. It is a first factor like the password: a person with an authenticator (or in a realm
// that requires one) still goes through the second step afterwards.
//   POST /realms/{realm}/oauth/email-code          emails a code (also the "send a new code" button), then shows the code page
//   POST /realms/{realm}/oauth/email-code/verify   checks the code, then continues exactly as after a correct password
// Both need the same login session as the password form (cookie + hidden field), and neither says whether an address has an account.

export const emailCodeRoutes = new Hono<AppEnv>();

const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Runs `work` after the response when the runtime allows it, so a known address cannot be told apart by how long the answer took. */
function afterResponse(c: Context<AppEnv>, work: () => Promise<void>): Promise<void> | void {
  const guarded = work().catch(() => undefined);
  try {
    c.executionCtx.waitUntil(guarded);
  } catch {
    return guarded; // no execution context (tests): finish before answering
  }
}

type Gate = {
  realm: Realm;
  client: Client;
  session: LoginSession;
  token: string;
  secret: string;
  form: Record<string, unknown>;
};

/** Everything both endpoints check first. A Response means "stop here". */
async function gate(c: Context<AppEnv>, type: string): Promise<Gate | Response> {
  const realm = c.var.realm;
  const fail = async (reason: string, response: Response) => {
    await c.var.record({ category: "authentication", type, outcome: "failure", reason });
    return response;
  };
  if (realm.status !== "active")
    return fail("realm_disabled", stop(c, 403, "Sign-in unavailable", "This realm is currently disabled.", realm));
  const secret = c.var.signingSecret;
  if (!realm.loginMethods.includes("email_otp") || !mailerConfigured(c.env) || !secret)
    return fail(
      "not_available",
      stop(c, 404, "Not available", "Signing in with an email code isn't set up here.", realm),
    );
  const expired = () =>
    fail(
      "session_expired",
      stop(
        c,
        400,
        "Sign-in expired",
        "This sign-in link is no longer valid. Go back to the application and start again.",
        realm,
      ),
    );
  // A form post from another origin is a forgery attempt, whatever it carries.
  const origin = c.req.header("origin");
  if (origin && origin !== new URL(c.req.url).origin) return expired();
  const form = await c.req.parseBody();
  const token = typeof form.session === "string" ? form.session : "";
  if (!token || token !== getCookie(c, COOKIE)) return expired();
  const session = await c.var.repositories.sessions.find(token);
  if (!session) return expired();
  const client = await c.var.repositories.clients.get(session.clientRef);
  if (!client || client.status !== "enabled") return expired();
  return { realm, client, session, token, secret, form };
}

const loginAgain = async (c: Context<AppEnv>, g: Gate, email: string, error: string, status: 400 | 429) =>
  renderPage(
    c,
    loginPage({
      action: `${cookiePath(g.realm)}/login`,
      session: g.token,
      clientName: g.client.name,
      email,
      error,
      forgotPasswordUrl: forgotPasswordUrl(c, g.realm),
      emailCodeAction: emailCodeUrl(c, g.realm),
      providers: await providerLinks(c, g.realm),
    }),
    brandingOf(g.realm, g.client),
    { status, formTargets: [originOf(g.session.redirectUri)] },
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
  if (!parsed.success) return loginAgain(c, g, typed.slice(0, 254), "Enter a valid email address.", 400);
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

  const factor = await c.var.repositories.mfa.get(found.user.id);
  const enrolled = factor?.confirmedAt != null;
  const state = { realm, client, session, token, user: found.user, record };
  if (enrolled || realm.requireMfa) return beginSecondStep(c, { ...state, enrolled });
  return finishSignIn(c, state, false);
});
