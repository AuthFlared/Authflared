import { Hono } from "hono";
import type { AppEnv } from "../app";
import { ACCOUNT_LOCKOUT } from "../domain/lockout";
import { spendPasswordTime, verifyPassword } from "../lib/password";
import { clientIp, withinLimit } from "../lib/rate-limit";
import type { UserRepository } from "../repositories/users";
import type { User } from "../schemas/user";
import { readAttempt } from "../sign-in/attempt";
import type { Recorder } from "../sign-in/finish";
import { expiredPage, realmDisabledPage, showLoginPage } from "../sign-in/pages";
import { continueSignIn } from "../sign-in/second-step";
import { brandingOf } from "../views/realm-branding";
import { renderTooManyRequests } from "../views/respond";

// Signing in with a password.
//   POST /realms/{realm}/oauth/login   checks the password, then sends the browser back to the client with a code (or, when a
//                                      second factor applies, to the second step in oauth-mfa.ts)

export const oauthLoginRoutes = new Hono<AppEnv>();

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

oauthLoginRoutes.post("/realms/:realm/oauth/login", async (c) => {
  const realm = c.var.realm;
  // One event per sign-in attempt. `email` is what was typed, so a failed attempt shows who was being tried.
  const record: Recorder = (outcome, reason, extra = {}) =>
    c.var.record({ category: "authentication", type: "login", outcome, reason, ...extra });
  if (realm.status !== "active") {
    await record("failure", "realm_disabled");
    return realmDisabledPage(c);
  }

  // Per client IP, before anything is looked up: the lockout protects one account, this slows one caller trying many.
  if (!(await withinLimit(c.env.LOGIN_LIMITER, `login:${clientIp(c)}`))) {
    await record("failure", "rate_limited");
    return renderTooManyRequests(c, brandingOf(realm));
  }

  const attempt = await readAttempt(c);
  if ("refused" in attempt) {
    await record("failure", attempt.refused);
    return expiredPage(c);
  }
  const { client, session, token, form } = attempt;

  const email = (typeof form.email === "string" ? form.email : "").trim().toLowerCase();
  const password = typeof form.password === "string" ? form.password : "";
  const again = (error: string, status: 400 | 401 = 401) =>
    showLoginPage(c, { client, token, redirectUri: session.redirectUri }, { email, error, status });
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

  return continueSignIn(c, { client, session, token, user, record });
});
