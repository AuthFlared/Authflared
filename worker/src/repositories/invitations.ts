import { randomToken, sha256Hex } from "../lib/secret";
import { eq, gt, isNotNull, isNull, lte, or } from "drizzle-orm";
import { invitations } from "./schema";
import { ScopedRepository } from "./scoped";

export type Invitation = { userId: string; continueUrl: string | null; expiresAt: number };

const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * Set-password links for people who have never signed in. The person holds a random token; the database holds only its
 * SHA-256. A link works once, until it expires, and issuing a new one for the same user kills the older ones.
 */
export class InvitationRepository extends ScopedRepository {
  /** Stores a new link for `userId` (replacing any unused ones) and returns the token to put in the URL. */
  async issue(
    input: { userId: string; clientRef: string | null; continueUrl: string | null },
    ttlSeconds: number,
    now = nowSeconds(),
  ): Promise<{ token: string; expiresAt: number }> {
    const token = randomToken(32);
    const expiresAt = now + ttlSeconds;
    await this.purgeExpired(now);
    await this.orm
      .delete(invitations)
      .where(this.inRealm(invitations, eq(invitations.userId, input.userId), isNull(invitations.usedAt)));
    await this.orm.insert(invitations).values({
      id: await sha256Hex(token),
      realmId: this.realmId,
      userId: input.userId,
      clientRef: input.clientRef,
      continueUrl: input.continueUrl,
      expiresAt,
      createdAt: now,
    });
    return { token, expiresAt };
  }

  /** The live link for this token in this realm, or null if it is unknown, used, expired, or another realm's. */
  async find(token: string, now = nowSeconds()): Promise<Invitation | null> {
    const [row] = await this.orm
      .select({ userId: invitations.userId, continueUrl: invitations.continueUrl, expiresAt: invitations.expiresAt })
      .from(invitations)
      .where(
        this.inRealm(
          invitations,
          eq(invitations.id, await sha256Hex(token)),
          isNull(invitations.usedAt),
          gt(invitations.expiresAt, now),
        ),
      );
    return row ?? null;
  }

  /** Spends the link. True only for the one caller that gets to use it. */
  async consume(token: string, now = nowSeconds()): Promise<boolean> {
    const result = await this.orm
      .update(invitations)
      .set({ usedAt: now })
      .where(
        this.inRealm(
          invitations,
          eq(invitations.id, await sha256Hex(token)),
          isNull(invitations.usedAt),
          gt(invitations.expiresAt, now),
        ),
      );
    return result.meta.changes > 0;
  }

  async purgeExpired(now = nowSeconds()): Promise<void> {
    await this.orm
      .delete(invitations)
      .where(this.inRealm(invitations, or(lte(invitations.expiresAt, now), isNotNull(invitations.usedAt))));
  }
}
