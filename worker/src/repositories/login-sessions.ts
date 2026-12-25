import type { RequestedClaims } from "../lib/claims";
import { randomToken, sha256Hex } from "../lib/secret";
import { eq, gt, lt, lte, sql } from "drizzle-orm";
import { loginSessions } from "./schema";
import { ScopedRepository } from "./scoped";

/** How long a person has to sign in after a client sends them to /oauth/authorize. */
export const LOGIN_SESSION_TTL_SECONDS = 10 * 60;

export type LoginSessionInput = {
  clientRef: string;
  redirectUri: string;
  scope: string;
  state: string | null;
  nonce: string | null;
  codeChallenge: string | null;
  codeChallengeMethod: "S256" | null;
  loginHint: string | null;
  /** Claims the application asked for by name (the `claims` parameter). */
  claims?: RequestedClaims | null;
};
export type MfaStage = "challenge" | "enroll" | "recovery";
/** userId, mfaStage and passwordVerifiedAt are set only after the password was verified; the second step reads the user from here and nowhere else. */
export type LoginSession = LoginSessionInput & {
  expiresAt: number;
  userId: string | null;
  mfaStage: MfaStage | null;
  mfaFailures: number;
  passwordVerifiedAt: number | null;
};

const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * The authorization request a client sent, kept until the user signs in. The browser holds a random token (in a
 * cookie and a hidden form field); the database holds only its SHA-256, so a leaked table cannot be replayed.
 */
export class LoginSessionRepository extends ScopedRepository {
  /** Stores the request and returns the token to give the browser. */
  async create(input: LoginSessionInput, now = nowSeconds()): Promise<string> {
    const token = randomToken(32);
    await this.purgeExpired(now);
    await this.orm.insert(loginSessions).values({
      ...input,
      id: await sha256Hex(token),
      realmId: this.realmId,
      expiresAt: now + LOGIN_SESSION_TTL_SECONDS,
    });
    return token;
  }

  /** The live session for this token in this realm, or null if it is unknown, expired, or belongs to another realm. */
  async find(token: string, now = nowSeconds()): Promise<LoginSession | null> {
    const [row] = await this.orm
      .select()
      .from(loginSessions)
      .where(
        this.inRealm(loginSessions, eq(loginSessions.id, await sha256Hex(token)), gt(loginSessions.expiresAt, now)),
      );
    return row
      ? {
          clientRef: row.clientRef,
          redirectUri: row.redirectUri,
          scope: row.scope,
          state: row.state,
          nonce: row.nonce,
          codeChallenge: row.codeChallenge,
          codeChallengeMethod: row.codeChallengeMethod,
          loginHint: row.loginHint,
          claims: row.claims,
          expiresAt: row.expiresAt,
          userId: row.userId,
          mfaStage: row.mfaStage,
          mfaFailures: row.mfaFailures,
          passwordVerifiedAt: row.passwordVerifiedAt,
        }
      : null;
  }

  /** The password was right: remember who, and what the second step is. Resets the wrong-code count for this attempt. */
  async beginSecondStep(token: string, userId: string, stage: MfaStage, now = nowSeconds()): Promise<boolean> {
    const result = await this.orm
      .update(loginSessions)
      .set({ userId, mfaStage: stage, mfaFailures: 0, passwordVerifiedAt: now })
      .where(
        this.inRealm(loginSessions, eq(loginSessions.id, await sha256Hex(token)), gt(loginSessions.expiresAt, now)),
      );
    return result.meta.changes === 1;
  }

  /** Remembers the trip to an identity provider: which one, a hash of the state sent, and the secrets needed to finish it. */
  async beginIdpTrip(
    token: string,
    trip: { idpId: string; stateHash: string; nonce: string; verifier: string },
    now = nowSeconds(),
  ): Promise<boolean> {
    const result = await this.orm
      .update(loginSessions)
      .set({ idpId: trip.idpId, idpState: trip.stateHash, idpNonce: trip.nonce, idpVerifier: trip.verifier })
      .where(
        this.inRealm(loginSessions, eq(loginSessions.id, await sha256Hex(token)), gt(loginSessions.expiresAt, now)),
      );
    return result.meta.changes === 1;
  }

  /**
   * Takes the trip back, once. The state must match what was stored; the stored values are cleared in the same statement that
   * checks them, so a replayed or parallel callback finds nothing. Null when the state is wrong, was already used, or expired.
   */
  async consumeIdpTrip(
    token: string,
    stateHash: string,
    now = nowSeconds(),
  ): Promise<{ idpId: string; nonce: string; verifier: string } | null> {
    const id = await sha256Hex(token);
    const [row] = await this.orm
      .select({ idpId: loginSessions.idpId, nonce: loginSessions.idpNonce, verifier: loginSessions.idpVerifier })
      .from(loginSessions)
      .where(
        this.inRealm(
          loginSessions,
          eq(loginSessions.id, id),
          eq(loginSessions.idpState, stateHash),
          gt(loginSessions.expiresAt, now),
        ),
      );
    if (!row?.idpId || !row.nonce || !row.verifier) return null;
    const cleared = await this.orm
      .update(loginSessions)
      .set({ idpId: null, idpState: null, idpNonce: null, idpVerifier: null })
      .where(this.inRealm(loginSessions, eq(loginSessions.id, id), eq(loginSessions.idpState, stateHash)))
      .returning({ id: loginSessions.id });
    return cleared.length === 1 ? { idpId: row.idpId, nonce: row.nonce, verifier: row.verifier } : null;
  }

  /** Remembers the passkey challenge this attempt is waiting for. A new one replaces the one before it. */
  async setPasskeyChallenge(token: string, challenge: string, now = nowSeconds()): Promise<boolean> {
    const result = await this.orm
      .update(loginSessions)
      .set({ passkeyChallenge: challenge })
      .where(
        this.inRealm(loginSessions, eq(loginSessions.id, await sha256Hex(token)), gt(loginSessions.expiresAt, now)),
      );
    return result.meta.changes === 1;
  }

  /** Takes the challenge back, once: of two requests answering it, only one gets it. Null when there is none or it expired. */
  async consumePasskeyChallenge(token: string, now = nowSeconds()): Promise<string | null> {
    const id = await sha256Hex(token);
    const [row] = await this.orm
      .select({ challenge: loginSessions.passkeyChallenge })
      .from(loginSessions)
      .where(this.inRealm(loginSessions, eq(loginSessions.id, id), gt(loginSessions.expiresAt, now)));
    if (!row?.challenge) return null;
    const cleared = await this.orm
      .update(loginSessions)
      .set({ passkeyChallenge: null })
      .where(this.inRealm(loginSessions, eq(loginSessions.id, id), eq(loginSessions.passkeyChallenge, row.challenge)))
      .returning({ id: loginSessions.id });
    return cleared.length === 1 ? row.challenge : null;
  }

  async setStage(token: string, stage: MfaStage): Promise<void> {
    await this.orm
      .update(loginSessions)
      .set({ mfaStage: stage })
      .where(this.inRealm(loginSessions, eq(loginSessions.id, await sha256Hex(token))));
  }

  /**
   * Charges one code attempt to this sign-in BEFORE the code is checked, in one statement. Returns the new attempt number, or null
   * when the attempt limit was already used up (or the session is gone). Parallel requests therefore share the same few attempts
   * instead of each seeing the old count.
   */
  async reserveMfaAttempt(token: string, max: number, now = nowSeconds()): Promise<number | null> {
    const [row] = await this.orm
      .update(loginSessions)
      .set({ mfaFailures: sql`${loginSessions.mfaFailures} + 1` })
      .where(
        this.inRealm(
          loginSessions,
          eq(loginSessions.id, await sha256Hex(token)),
          lt(loginSessions.mfaFailures, max),
          gt(loginSessions.expiresAt, now),
        ),
      )
      .returning({ mfaFailures: loginSessions.mfaFailures });
    return row?.mfaFailures ?? null;
  }

  async delete(token: string): Promise<void> {
    await this.orm
      .delete(loginSessions)
      .where(this.inRealm(loginSessions, eq(loginSessions.id, await sha256Hex(token))));
  }

  async purgeExpired(now = nowSeconds()): Promise<void> {
    await this.orm.delete(loginSessions).where(this.inRealm(loginSessions, lte(loginSessions.expiresAt, now)));
  }
}
