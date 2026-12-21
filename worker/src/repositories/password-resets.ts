import { randomToken, sha256Hex } from "../lib/secret";
import { desc, eq, gt, isNotNull, isNull, lte, or } from "drizzle-orm";
import { passwordResets } from "./schema";
import { ScopedRepository } from "./scoped";

export type PasswordReset = { userId: string; continueUrl: string | null; expiresAt: number };

const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * Reset links for people who forgot their password. The person holds a random token; the database holds only its
 * SHA-256. A link works once, until it expires, and issuing a new one for the same user kills the older ones.
 */
export class PasswordResetRepository extends ScopedRepository {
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
      .delete(passwordResets)
      .where(this.inRealm(passwordResets, eq(passwordResets.userId, input.userId), isNull(passwordResets.usedAt)));
    await this.orm.insert(passwordResets).values({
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
  async find(token: string, now = nowSeconds()): Promise<PasswordReset | null> {
    const [row] = await this.orm
      .select({
        userId: passwordResets.userId,
        continueUrl: passwordResets.continueUrl,
        expiresAt: passwordResets.expiresAt,
      })
      .from(passwordResets)
      .where(
        this.inRealm(
          passwordResets,
          eq(passwordResets.id, await sha256Hex(token)),
          isNull(passwordResets.usedAt),
          gt(passwordResets.expiresAt, now),
        ),
      );
    return row ?? null;
  }

  /** When the newest unused link for this person was issued, or null. Lets the caller refuse to mail them again too soon. */
  async latestIssuedAt(userId: string): Promise<number | null> {
    const [row] = await this.orm
      .select({ createdAt: passwordResets.createdAt })
      .from(passwordResets)
      .where(this.inRealm(passwordResets, eq(passwordResets.userId, userId), isNull(passwordResets.usedAt)))
      .orderBy(desc(passwordResets.createdAt))
      .limit(1);
    return row?.createdAt ?? null;
  }

  /** Spends the link. True only for the one caller that gets to use it. */
  async consume(token: string, now = nowSeconds()): Promise<boolean> {
    const result = await this.orm
      .update(passwordResets)
      .set({ usedAt: now })
      .where(
        this.inRealm(
          passwordResets,
          eq(passwordResets.id, await sha256Hex(token)),
          isNull(passwordResets.usedAt),
          gt(passwordResets.expiresAt, now),
        ),
      );
    return result.meta.changes > 0;
  }

  async purgeExpired(now = nowSeconds()): Promise<void> {
    await this.orm
      .delete(passwordResets)
      .where(this.inRealm(passwordResets, or(lte(passwordResets.expiresAt, now), isNotNull(passwordResets.usedAt))));
  }
}
