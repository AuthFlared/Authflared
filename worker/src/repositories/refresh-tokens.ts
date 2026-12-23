import type { RequestedClaims } from "../lib/claims";
import { randomToken, sha256Hex } from "../lib/secret";
import { eq, gt, isNull, lte, max, sql } from "drizzle-orm";
import { refreshTokens } from "./schema";
import { ScopedRepository } from "./scoped";

export type RefreshGrant = { userId: string; scope: string; familyId: string; claims: RequestedClaims | null };

const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * Refresh tokens, stored only as a SHA-256 of the token the client holds. Every token from one sign-in shares a family.
 * With rotation, each token works once and is swapped for the next; if a used token is ever presented again, someone
 * has a copy they should not, so the whole family is revoked.
 */
export class RefreshTokenRepository extends ScopedRepository {
  /**
   * Stores a new token and returns the value to give the client. Null when the family has been revoked: a replay or a
   * sign-out can land between redeeming the old token and storing its replacement. The insert reads the family's state in
   * the same statement, so the replacement is then stored already revoked and can never outlive its family.
   */
  async issue(
    input: { clientRef: string; userId: string; scope: string; familyId: string; claims?: RequestedClaims | null },
    ttlSeconds: number,
    now = nowSeconds(),
  ): Promise<string | null> {
    const token = randomToken(32);
    await this.purgeExpired(now);
    const familyRevokedAt = this.orm
      .select({ at: max(refreshTokens.revokedAt) })
      .from(refreshTokens)
      .where(this.inRealm(refreshTokens, eq(refreshTokens.familyId, input.familyId)));
    const [stored] = await this.orm
      .insert(refreshTokens)
      .values({
        id: await sha256Hex(token),
        realmId: this.realmId,
        clientRef: input.clientRef,
        userId: input.userId,
        familyId: input.familyId,
        scope: input.scope,
        claims: input.claims,
        expiresAt: now + ttlSeconds,
        revokedAt: sql`(${familyRevokedAt})`,
      })
      .returning({ revokedAt: refreshTokens.revokedAt });
    return stored && stored.revokedAt === null ? token : null;
  }

  /**
   * Redeems a token for the client it was issued to. Null if it is unknown, expired, revoked, issued to another client,
   * or already used. With `rotate`, success marks it used in the same statement that checks it, so two concurrent
   * refreshes cannot both win; the loser, and anyone replaying the token later, gets its family revoked.
   */
  async redeem(token: string, clientRef: string, rotate: boolean, now = nowSeconds()): Promise<RefreshGrant | null> {
    const id = await sha256Hex(token);
    const [row] = await this.orm
      .select()
      .from(refreshTokens)
      .where(this.inRealm(refreshTokens, eq(refreshTokens.id, id), eq(refreshTokens.clientRef, clientRef)));
    if (!row || row.revokedAt !== null || row.expiresAt <= now) return null;

    const won = row.usedAt === null && (!rotate || (await this.markUsed(id, now)));
    if (!won) {
      await this.revokeFamily(row.familyId, now);
      return null;
    }
    return { userId: row.userId, scope: row.scope, familyId: row.familyId, claims: row.claims };
  }

  /**
   * Looks a token up for introspection, without using it up. Null unless it belongs to `clientRef` and is still good:
   * not expired, revoked, or (once rotated) used.
   */
  async inspect(
    token: string,
    clientRef: string,
    now = nowSeconds(),
  ): Promise<(RefreshGrant & { expiresAt: number; issuedAt: number }) | null> {
    const [row] = await this.orm
      .select()
      .from(refreshTokens)
      .where(
        this.inRealm(
          refreshTokens,
          eq(refreshTokens.id, await sha256Hex(token)),
          eq(refreshTokens.clientRef, clientRef),
        ),
      );
    if (!row || row.revokedAt !== null || row.usedAt !== null || row.expiresAt <= now) return null;
    return {
      userId: row.userId,
      scope: row.scope,
      familyId: row.familyId,
      claims: row.claims,
      expiresAt: row.expiresAt,
      issuedAt: row.createdAt,
    };
  }

  private async markUsed(id: string, now: number): Promise<boolean> {
    const result = await this.orm
      .update(refreshTokens)
      .set({ usedAt: now })
      .where(
        this.inRealm(
          refreshTokens,
          eq(refreshTokens.id, id),
          isNull(refreshTokens.usedAt),
          isNull(refreshTokens.revokedAt),
        ),
      );
    return result.meta.changes === 1;
  }

  /**
   * Ends the sign-in a token belongs to, so it and every other token from the same sign-in stop working. Only the client the
   * token was issued to can do this. The caller must not reveal whether it found anything (RFC 7009).
   */
  async revoke(token: string, clientRef: string, now = nowSeconds()): Promise<{ userId: string } | null> {
    const [row] = await this.orm
      .select({ familyId: refreshTokens.familyId, userId: refreshTokens.userId })
      .from(refreshTokens)
      .where(
        this.inRealm(
          refreshTokens,
          eq(refreshTokens.id, await sha256Hex(token)),
          eq(refreshTokens.clientRef, clientRef),
        ),
      );
    if (!row) return null;
    await this.revokeFamily(row.familyId, now);
    return { userId: row.userId }; // for the audit log only: the endpoint's answer never depends on it
  }

  /** Whether a sign-in (the family id an access token carries as `sid`) still has a live refresh token, i.e. was not logged out. */
  async isFamilyActive(familyId: string, now = nowSeconds()): Promise<boolean> {
    const [row] = await this.orm
      .select({ id: refreshTokens.id })
      .from(refreshTokens)
      .where(
        this.inRealm(
          refreshTokens,
          eq(refreshTokens.familyId, familyId),
          isNull(refreshTokens.revokedAt),
          gt(refreshTokens.expiresAt, now),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async revokeFamily(familyId: string, now = nowSeconds(), clientRef?: string): Promise<void> {
    await this.orm
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(
        this.inRealm(
          refreshTokens,
          eq(refreshTokens.familyId, familyId),
          isNull(refreshTokens.revokedAt),
          clientRef === undefined ? undefined : eq(refreshTokens.clientRef, clientRef),
        ),
      );
  }

  /** Ends every sign-in a person has in this realm, so none of their refresh tokens (or the access tokens tied to them) work again. */
  async revokeAllForUser(userId: string, now = nowSeconds()): Promise<void> {
    await this.orm
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(this.inRealm(refreshTokens, eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
  }

  async purgeExpired(now = nowSeconds()): Promise<void> {
    await this.orm.delete(refreshTokens).where(this.inRealm(refreshTokens, lte(refreshTokens.expiresAt, now)));
  }
}
