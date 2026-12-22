import { Hono } from "hono";
import type { AppEnv } from "../app";
import { ACCOUNT_LOCKOUT } from "../domain/lockout";
import { generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode } from "../lib/recovery-codes";
import { matchTotp } from "../lib/totp";
import { endAttempt, readAttempt } from "../sign-in/attempt";
import { finishSignIn, type Recorder, type SignInState } from "../sign-in/finish";
import { expiredPage, originOf, realmDisabledPage, stop } from "../sign-in/pages";
import { enrollment, mfaAction, openFactor, refuseSecondStep } from "../sign-in/second-step";
import { mfaChallengePage, mfaEnrollPage, recoveryCodesPage } from "../views/pages";
import { brandingOf } from "../views/realm-branding";
import { renderPage } from "../views/respond";

// The second step of a sign-in.
//   POST /realms/{realm}/oauth/mfa   a TOTP code, a recovery code, or first-time enrollment

// A person has this long between the right password and the right code; this many wrong codes end the attempt.
const MFA_STEP_SECONDS = 5 * 60;
const MFA_MAX_FAILURES = 5;

export const oauthMfaRoutes = new Hono<AppEnv>();

oauthMfaRoutes.post("/realms/:realm/oauth/mfa", async (c) => {
  const realm = c.var.realm;
  const record: Recorder = (outcome, reason, extra = {}) =>
    c.var.record({ category: "authentication", type: "login", outcome, reason, ...extra });
  const expired = async (reason: string, who: { actorId?: string; actorEmail?: string } = {}) => {
    await c.var.record({ category: "authentication", type: "mfa.verify", outcome: "failure", reason, ...who });
    return expiredPage(c);
  };
  if (realm.status !== "active") return realmDisabledPage(c);

  const attempt = await readAttempt(c);
  if ("refused" in attempt) return expired(attempt.refused);
  const { client, session, token, form } = attempt;

  // Who is signing in comes from the server-side session, set only after a correct password. The form cannot name a user.
  const now = Math.floor(Date.now() / 1000);
  if (!session.userId || !session.mfaStage || session.passwordVerifiedAt === null)
    return expired("password_step_skipped");
  if (now - session.passwordVerifiedAt > MFA_STEP_SECONDS) {
    await endAttempt(c, token);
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
    return refuseSecondStep(c, token, "user_unavailable", mfaEvent);
  const user = waiting.user;
  const key = c.var.signingSecret;
  if (!key) return refuseSecondStep(c, token, "not_configured", mfaEvent);

  const kind = typeof form.kind === "string" ? form.kind : "";
  const submitted = typeof form.code === "string" ? form.code.trim() : "";
  const state: SignInState = { client, session, token, user, record };
  const options = { formTargets: [originOf(session.redirectUri)] };
  const branding = brandingOf(realm, client);

  // Every code attempt is charged BEFORE the code is checked: once to this sign-in and once to the account (the same lockout as
  // wrong passwords). Charging after the check would let any number of parallel requests each be checked before the counters
  // moved. A success resets the account's count (finishSignIn); the attempt is over when either budget is used up.
  const tooMany = async (reason: string) => {
    await endAttempt(c, token);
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
    if (attempt === null) return tooMany("too_many_codes");
    if (!(await c.var.repositories.users.reserveAttempt(user.id, ACCOUNT_LOCKOUT.maxAttempts, ACCOUNT_LOCKOUT.seconds)))
      return tooMany("account_locked");
    return attempt;
  };
  // A wrong code: already charged, so only log it, and end the attempt when this was the last one allowed.
  const wrong = async (attempt: number, reason: string, redo: (error: string) => Response | Promise<Response>) => {
    await mfaEvent("mfa.verify", "failure", reason);
    if (attempt >= MFA_MAX_FAILURES) return tooMany("too_many_codes");
    return redo("That code didn't work. Check your authenticator app and try again.");
  };

  if (session.mfaStage === "challenge" && (kind === "code" || kind === "recovery")) {
    const redo = (error: string) =>
      renderPage(c, mfaChallengePage({ action: mfaAction(realm), session: token, error }), branding, {
        ...options,
        status: 401,
      });
    const used = await reserveAttempt();
    if (typeof used !== "number") return used;
    if (kind === "recovery") {
      const normalized = normalizeRecoveryCode(submitted);
      if (
        !normalized ||
        !(await c.var.repositories.mfaRecovery.consume(user.id, await hashRecoveryCode(key, normalized)))
      )
        return wrong(used, "wrong_recovery_code", redo);
      await mfaEvent("mfa.recovery_used", "success", null);
      return finishSignIn(c, state, true);
    }
    const found = await openFactor(c, key, user);
    if (!found || !found.secret || found.factor.confirmedAt === null)
      return refuseSecondStep(c, token, "no_factor", mfaEvent);
    const step = await matchTotp(found.secret, submitted, now, found.factor.lastUsedStep);
    // useStep is one conditional write, so two requests carrying the same code cannot both pass.
    if (step === null || !(await c.var.repositories.mfa.useStep(user.id, step)))
      return wrong(used, step === null ? "wrong_code" : "code_reused", redo);
    await mfaEvent("mfa.verify", "success", null);
    return finishSignIn(c, state, true);
  }

  if (session.mfaStage === "enroll" && kind === "enroll") {
    const used = await reserveAttempt();
    if (typeof used !== "number") return used;
    const found = await openFactor(c, key, user);
    if (!found || !found.secret || found.factor.confirmedAt !== null)
      return refuseSecondStep(c, token, "no_pending_factor", mfaEvent);
    const redo = (error: string) =>
      renderPage(
        c,
        mfaEnrollPage({ action: mfaAction(realm), session: token, ...enrollment(realm, user, found.secret!), error }),
        branding,
        { ...options, status: 401 },
      );
    const step = await matchTotp(found.secret, submitted, now, 0);
    if (step === null || !(await c.var.repositories.mfa.useStep(user.id, step)))
      return wrong(used, "wrong_enroll_code", redo);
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
      return refuseSecondStep(c, token, "enroll_failed", mfaEvent);
    }
    await mfaEvent("mfa.enroll", "success", null);
    return renderPage(c, recoveryCodesPage({ action: mfaAction(realm), session: token, codes }), branding, options);
  }

  if (session.mfaStage === "recovery" && kind === "continue") return finishSignIn(c, state, true);

  return expired("wrong_step", { actorId: user.id, actorEmail: user.email });
});
