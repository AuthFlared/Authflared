import { randomToken, sha256Hex } from "../lib/secret";
import { eq, gt, isNull, lte } from "drizzle-orm";
import { authorizationCodes } from "./schema";
import { ScopedRepository } from "./scoped";

/** A code is meant to be exchanged within moments of the redirect. */
export const AUTHORIZATION_CODE_TTL_SECONDS = 60;

export type AuthorizationCodeInput = {
  clientRef: string;
  userId: string;
  redirectUri: string;
  scope: string;
  nonce: string | null;
  codeChallenge: string | null;
  codeChallengeMethod: "S256" | null;
  /** When the person last proved who they are, for the ID token's auth_time. Null for a code issued before this was recorded. */
  authTime?: number | null;
};

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Single-use authorization codes, stored only as a SHA-256 of the code the client receives. */
export class AuthorizationCodeRepository extends ScopedRepository {
  /** Stores a code for a signed-in user and returns the value to send to the client. */
  async issue(input: AuthorizationCodeInput, now = nowSeconds()): Promise<string> {
    const code = randomToken(32);
    await this.purgeExpired(now);
    await this.orm.insert(authorizationCodes).values({
      ...input,
      id: await sha256Hex(code),
      realmId: this.realmId,
      expiresAt: now + AUTHORIZATION_CODE_TTL_SECONDS,
    });
    return code;
  }

  /**
   * Redeems a code. Returns what it was issued for, or null if it is unknown, expired, already used, or from another
   * realm. The UPDATE both checks and marks the code in one statement, so two concurrent requests cannot both win.
   */
  async consume(code: string, now = nowSeconds()): Promise<AuthorizationCodeInput | null> {
    const id = await sha256Hex(code);
    const result = await this.orm
      .update(authorizationCodes)
      .set({ usedAt: now })
      .where(
        this.inRealm(
          authorizationCodes,
          eq(authorizationCodes.id, id),
          isNull(authorizationCodes.usedAt),
          gt(authorizationCodes.expiresAt, now),
        ),
      );
    if (result.meta.changes !== 1) return null;
    const [row] = await this.orm
      .select()
      .from(authorizationCodes)
      .where(this.inRealm(authorizationCodes, eq(authorizationCodes.id, id)));
    return row
      ? {
          clientRef: row.clientRef,
          userId: row.userId,
          redirectUri: row.redirectUri,
          scope: row.scope,
          nonce: row.nonce,
          codeChallenge: row.codeChallenge,
          codeChallengeMethod: row.codeChallengeMethod,
          authTime: row.authTime,
        }
      : null;
  }

  async purgeExpired(now = nowSeconds()): Promise<void> {
    await this.orm
      .delete(authorizationCodes)
      .where(this.inRealm(authorizationCodes, lte(authorizationCodes.expiresAt, now)));
  }
}
