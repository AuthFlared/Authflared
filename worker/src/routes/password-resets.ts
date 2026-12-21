import { z } from "@hono/zod-openapi";
import { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../app";
import { hashPassword } from "../lib/password";
import { mailerConfigured, sendMail } from "../lib/mailer";
import { PASSWORD_RESET_COOLDOWN_SECONDS, PASSWORD_RESET_TTL_SECONDS } from "../lib/service";
import { requireService } from "../middleware/require-service";
import type { Realm } from "../schemas/realm";
import {
  errorPage,
  forgotPasswordPage,
  forgotPasswordSentPage,
  passwordResetDonePage,
  resetPasswordPage,
} from "../views/pages";
import { renderPage } from "../views/respond";
import { brandingOf } from "../views/realm-branding";

// Password reset: how someone who has forgotten their password chooses a new one.
//   GET  /realms/{realm}/forgot-password          the "Forgot your password?" page: asks for an email address
//   POST /realms/{realm}/forgot-password          emails a reset link to that address, if it belongs to an active person
//   POST /realms/{realm}/password-resets          alternatively, a trusted application (a service client holding users:reset_password) asks for a link
//   GET  /realms/{realm}/password-reset/{token}   the page the person opens from the email the application sent them
//   POST /realms/{realm}/password-reset/{token}   sets the new password and ends every other sign-in
// The link only ever travels by email (or, for the service endpoint, to a trusted application that emails it), so only someone
// who controls the address can use it. The forgot-password form answers identically for every address, takes the same time
// (the work runs after the response), and will not mail the same person twice within a couple of minutes.
// A link is only ever issued for an active person; invited people use their invitation and disabled people get nothing.
// Resetting a password does not touch multi-factor enrollment, so a second factor is still required at the next sign-in.
// Plain Hono rather than OpenAPI routes, like the other machine and browser endpoints.

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };

const ResetBody = z
  .object({
    email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
    continueUrl: z.string().max(2048).optional(),
  })
  .strict();

export const passwordResetRoutes = new Hono<AppEnv>();

passwordResetRoutes.post("/realms/:realm/password-resets", requireService("users:reset_password"), async (c) => {
  const realm = c.var.realm;
  const bad = (message: string) => c.json({ error: "invalid_request", error_description: message }, 400, NO_STORE);

  let input: z.infer<typeof ResetBody>;
  try {
    const parsed = ResetBody.safeParse(await c.req.json());
    if (!parsed.success) return bad("Send a JSON object with a valid email (and optionally continueUrl).");
    input = parsed.data;
  } catch {
    return bad("The request body must be JSON.");
  }

  // The person is only ever sent to an application registered in this realm, never an arbitrary address.
  let continueUrl: string | null = null;
  if (input.continueUrl) {
    let origin: string;
    try {
      origin = new URL(input.continueUrl).origin;
    } catch {
      return bad("continueUrl is not a valid URL.");
    }
    if (!(await c.var.repositories.clients.redirectOrigins()).has(origin))
      return bad("continueUrl must belong to an application registered in this realm.");
    continueUrl = input.continueUrl;
  }

  // The caller is trusted, so it is told why there is no link; it should still answer its own users the same way every time.
  const found = await c.var.repositories.users.findForLogin(input.email);
  const user = found?.user;
  const refuse = async (reason: string, status: string | null) => {
    await c.var.record({
      category: "authentication",
      type: "password_reset.request",
      outcome: "failure",
      reason,
      actorEmail: input.email,
      clientId: c.var.serviceClient.clientId,
    });
    return c.json({ userId: user?.id ?? null, status, resetUrl: null, expiresAt: null }, 200, NO_STORE);
  };
  if (!user) return refuse("unknown_user", null);
  // Only a person with an active account can be given a link. An invited person has no password to reset (they have an
  // invitation), and a disabled one must not be able to get back in.
  if (user.status !== "active") return refuse(`user_${user.status}`, user.status);

  const { token, expiresAt } = await c.var.repositories.passwordResets.issue(
    { userId: user.id, clientRef: c.var.serviceClient.id, continueUrl },
    PASSWORD_RESET_TTL_SECONDS,
  );
  await c.var.record({
    category: "authentication",
    type: "password_reset.request",
    outcome: "success",
    actorId: user.id,
    actorEmail: user.email,
    clientId: c.var.serviceClient.clientId,
  });
  const resetUrl = `${new URL(c.req.url).origin}/realms/${realm.name}/password-reset/${token}`;
  return c.json(
    { userId: user.id, status: user.status, resetUrl, expiresAt: new Date(expiresAt * 1000).toISOString() },
    200,
    NO_STORE,
  );
});

const stop = (c: Context<AppEnv>, realm: Realm, title: string, message: string, status: 400 | 403 = 400) =>
  renderPage(c, errorPage({ title, message }), brandingOf(realm), { status });

const GONE = [
  "Link no longer valid",
  "This password reset link has expired or was already used. Ask for a new one.",
] as const;

/** The reset for this token, if it can still be used: live, and its user is still an active person. */
async function usable(c: Context<AppEnv>, token: string) {
  const reset = await c.var.repositories.passwordResets.find(token);
  if (!reset) return null;
  const user = await c.var.repositories.users.get(reset.userId);
  if (!user || user.status !== "active") return null;
  return { reset, user };
}

passwordResetRoutes.get("/realms/:realm/password-reset/:token", async (c) => {
  const realm = c.var.realm;
  if (realm.status !== "active") return stop(c, realm, "Unavailable", "This realm is currently disabled.", 403);
  const found = await usable(c, c.req.param("token"));
  if (!found) return stop(c, realm, ...GONE);
  const origin = found.reset.continueUrl ? new URL(found.reset.continueUrl).origin : undefined;
  return renderPage(
    c,
    resetPasswordPage({ action: c.req.path, email: found.user.email, minLength: realm.passwordMinLength }),
    brandingOf(realm),
    { formTargets: origin ? [origin] : undefined },
  );
});

passwordResetRoutes.post("/realms/:realm/password-reset/:token", async (c) => {
  const realm = c.var.realm;
  const token = c.req.param("token");
  if (realm.status !== "active") return stop(c, realm, "Unavailable", "This realm is currently disabled.", 403);

  // A form post from another origin is a forgery attempt, whatever it carries.
  const origin = c.req.header("origin");
  if (origin && origin !== new URL(c.req.url).origin) return stop(c, realm, ...GONE);

  const found = await usable(c, token);
  if (!found) return stop(c, realm, ...GONE);
  const targets = found.reset.continueUrl ? [new URL(found.reset.continueUrl).origin] : undefined;
  const again = (error: string) =>
    renderPage(
      c,
      resetPasswordPage({ action: c.req.path, email: found.user.email, minLength: realm.passwordMinLength, error }),
      brandingOf(realm),
      { status: 400, formTargets: targets },
    );

  const form = await c.req.parseBody();
  const password = typeof form.password === "string" ? form.password : "";
  const confirm = typeof form.confirm === "string" ? form.confirm : "";
  if (password.length < realm.passwordMinLength) return again(`Use at least ${realm.passwordMinLength} characters.`);
  if (password.length > 1024) return again("That password is too long.");
  if (password !== confirm) return again("The two passwords don't match.");

  const hash = await hashPassword(password);
  const who = { actorId: found.user.id, actorEmail: found.user.email };
  // Spend the link first: only the one request that wins it may set a password. A wrong-format password above never burns it.
  if (!(await c.var.repositories.passwordResets.consume(token))) return stop(c, realm, ...GONE);
  if (!(await c.var.repositories.users.resetPassword(found.user.id, hash))) {
    await c.var.record({
      category: "authentication",
      type: "password_reset.complete",
      outcome: "failure",
      reason: "user_not_active",
      ...who,
    });
    return stop(c, realm, ...GONE);
  }

  // Whoever knew the old password (or held a stolen session) is signed out: that is usually why a person resets it.
  await c.var.repositories.ssoSessions.deleteForUser(found.user.id);
  await c.var.repositories.refreshTokens.revokeAllForUser(found.user.id);
  await c.var.record({ category: "authentication", type: "password_reset.complete", outcome: "success", ...who });

  if (found.reset.continueUrl) {
    c.header("Cache-Control", "no-store");
    return c.redirect(found.reset.continueUrl, 302);
  }
  return renderPage(c, passwordResetDonePage(), brandingOf(realm));
});

// ---- Self-service: "Forgot your password?" on the sign-in page.

/** Runs `work` after the response when the runtime allows it, so a known address cannot be told apart by how long the answer took. */
function afterResponse(c: Context<AppEnv>, work: () => Promise<void>): Promise<void> | void {
  const guarded = work().catch(() => undefined);
  try {
    c.executionCtx.waitUntil(guarded);
  } catch {
    return guarded; // no execution context (tests): finish before answering
  }
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

passwordResetRoutes.get("/realms/:realm/forgot-password", (c) => {
  const realm = c.var.realm;
  if (realm.status !== "active") return stop(c, realm, "Unavailable", "This realm is currently disabled.", 403);
  if (!mailerConfigured(c.env))
    return stop(c, realm, "Not available", "Password reset by email is not set up here. Contact an administrator.");
  return renderPage(c, forgotPasswordPage({ action: c.req.path }), brandingOf(realm));
});

passwordResetRoutes.post("/realms/:realm/forgot-password", async (c) => {
  const realm = c.var.realm;
  if (realm.status !== "active") return stop(c, realm, "Unavailable", "This realm is currently disabled.", 403);
  if (!mailerConfigured(c.env))
    return stop(c, realm, "Not available", "Password reset by email is not set up here. Contact an administrator.");

  // A form post from another origin is a forgery attempt, whatever it carries.
  const origin = c.req.header("origin");
  if (origin && origin !== new URL(c.req.url).origin)
    return stop(c, realm, "Request refused", "This request did not come from this page. Go back and try again.");

  // Per client IP, before anything is looked up, so the answer says nothing about any account. (The per-person cooldown
  // below stops an inbox being flooded from many IPs.) The binding is declared in wrangler.jsonc; without it (local
  // tests) there is no limit.
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  if (c.env.FORGOT_PASSWORD_LIMITER && !(await c.env.FORGOT_PASSWORD_LIMITER.limit({ key: `forgot:${ip}` })).success) {
    await c.var.record({
      category: "authentication",
      type: "password_reset.request",
      outcome: "failure",
      reason: "rate_limited",
      details: { via: "forgot_password" },
    });
    c.header("Retry-After", "60");
    return renderPage(
      c,
      errorPage({ title: "Too many requests", message: "Please wait a minute and try again." }),
      brandingOf(realm),
      { status: 429 },
    );
  }

  const form = await c.req.parseBody();
  const typed = typeof form.email === "string" ? form.email : "";
  const parsed = ResetBody.shape.email.safeParse(typed);
  if (!parsed.success)
    return renderPage(
      c,
      forgotPasswordPage({ action: c.req.path, email: typed.slice(0, 254), error: "Enter a valid email address." }),
      brandingOf(realm),
      { status: 400 },
    );
  const email = parsed.data;

  const baseUrl = new URL(c.req.url).origin;
  const record = async (outcome: "success" | "failure", reason: string | null, who: { id?: string } = {}) =>
    await c.var.record({
      category: "authentication",
      type: "password_reset.request",
      outcome,
      reason,
      actorId: who.id ?? null,
      actorEmail: email,
      details: { via: "forgot_password" },
    });

  const work = async () => {
    const user = (await c.var.repositories.users.findForLogin(email))?.user;
    if (!user) return record("failure", "unknown_user");
    // An invited person has no password to forget (they have an invitation), and a disabled one must not get back in.
    if (user.status !== "active") return record("failure", `user_${user.status}`, { id: user.id });

    const last = await c.var.repositories.passwordResets.latestIssuedAt(user.id);
    if (last !== null && nowSeconds() - last < PASSWORD_RESET_COOLDOWN_SECONDS)
      return record("failure", "too_soon", { id: user.id });

    const { token } = await c.var.repositories.passwordResets.issue(
      { userId: user.id, clientRef: null, continueUrl: null },
      PASSWORD_RESET_TTL_SECONDS,
    );
    const link = `${baseUrl}/realms/${realm.name}/password-reset/${token}`;
    const sent = await sendMail(c.env, {
      to: user.email,
      fromName: realm.displayName,
      subject: `Reset your ${realm.displayName} password`,
      text: [
        `Hello ${user.displayName},`,
        "",
        `Someone asked to reset the password for your ${realm.displayName} account. To choose a new one, open this link:`,
        "",
        link,
        "",
        "It works once and expires in one hour. If you did not ask for this, you can ignore this email: your password has not changed.",
        "",
      ].join("\n"),
    });
    return record(sent ? "success" : "failure", sent ? null : "mail_failed", { id: user.id });
  };

  await afterResponse(c, work);
  return renderPage(c, forgotPasswordSentPage(), brandingOf(realm));
});
