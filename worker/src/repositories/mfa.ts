import { count, eq, isNull, lt, sql } from "drizzle-orm";
import { mfaFactors, mfaRecoveryCodes } from "./schema";
import { ScopedRepository } from "./scoped";

export type MfaFactor = {
  id: string;
  userId: string;
  secret: { ciphertext: string; iv: string };
  confirmedAt: number | null;
  lastUsedStep: number;
};

const toFactor = (row: typeof mfaFactors.$inferSelect): MfaFactor => ({
  id: row.id,
  userId: row.userId,
  secret: { ciphertext: row.secretCiphertext, iv: row.secretIv },
  confirmedAt: row.confirmedAt,
  lastUsedStep: row.lastUsedStep,
});

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** A user's TOTP factor. One per user (a unique key), so there is never a question of which secret applies. */
export class MfaFactorRepository extends ScopedRepository {
  async get(userId: string): Promise<MfaFactor | null> {
    const [row] = await this.orm
      .select()
      .from(mfaFactors)
      .where(this.inRealm(mfaFactors, eq(mfaFactors.userId, userId)));
    return row ? toFactor(row) : null;
  }

  /**
   * Starts (or restarts) an enrollment with a new, unconfirmed secret. Refuses when the user already has a CONFIRMED factor: a
   * factor is never replaced from the sign-in page, only removed by an administrator. Returns false in that case.
   */
  async startEnrollment(userId: string, secret: { ciphertext: string; iv: string }): Promise<boolean> {
    await this.orm
      .insert(mfaFactors)
      .values({
        id: crypto.randomUUID(),
        realmId: this.realmId,
        userId,
        secretCiphertext: secret.ciphertext,
        secretIv: secret.iv,
      })
      .onConflictDoUpdate({
        target: [mfaFactors.realmId, mfaFactors.userId],
        set: {
          secretCiphertext: secret.ciphertext,
          secretIv: secret.iv,
          lastUsedStep: 0,
          createdAt: sql`(strftime('%s', 'now'))`,
        },
        setWhere: isNull(mfaFactors.confirmedAt),
      });
    // The upsert changes nothing when a confirmed factor exists, so check what is there now.
    const now = await this.get(userId);
    return now !== null && now.confirmedAt === null && now.secret.ciphertext === secret.ciphertext;
  }

  /**
   * Accepts `step` for this factor only if it is newer than every step used so far. The check and the write are one statement,
   * so two requests carrying the same code cannot both succeed. For an unconfirmed factor this also confirms it.
   */
  async useStep(userId: string, step: number, now = nowSeconds()): Promise<boolean> {
    const result = await this.orm
      .update(mfaFactors)
      .set({ lastUsedStep: step, confirmedAt: sql`COALESCE(${mfaFactors.confirmedAt}, ${now})` })
      .where(this.inRealm(mfaFactors, eq(mfaFactors.userId, userId), lt(mfaFactors.lastUsedStep, step)));
    return result.meta.changes === 1;
  }

  async remove(userId: string): Promise<void> {
    await this.orm.delete(mfaFactors).where(this.inRealm(mfaFactors, eq(mfaFactors.userId, userId)));
  }
}

/** A user's recovery codes, as keyed hashes. */
export class MfaRecoveryRepository extends ScopedRepository {
  /** Replaces all of the user's codes with these hashes (one batch, so there is never a half-written set). */
  async replaceAll(userId: string, hashes: string[]): Promise<void> {
    const removeOld = this.orm
      .delete(mfaRecoveryCodes)
      .where(this.inRealm(mfaRecoveryCodes, eq(mfaRecoveryCodes.userId, userId)));
    const inserts = hashes.map((codeHash) =>
      this.orm.insert(mfaRecoveryCodes).values({ id: crypto.randomUUID(), realmId: this.realmId, userId, codeHash }),
    );
    await this.orm.batch([removeOld, ...inserts]);
  }

  /** Marks one unused code as used. True only for the request that actually used it. */
  async consume(userId: string, hash: string, now = nowSeconds()): Promise<boolean> {
    const result = await this.orm
      .update(mfaRecoveryCodes)
      .set({ usedAt: now })
      .where(
        this.inRealm(
          mfaRecoveryCodes,
          eq(mfaRecoveryCodes.userId, userId),
          eq(mfaRecoveryCodes.codeHash, hash),
          isNull(mfaRecoveryCodes.usedAt),
        ),
      );
    return result.meta.changes === 1;
  }

  async remaining(userId: string): Promise<number> {
    const [row] = await this.orm
      .select({ n: count() })
      .from(mfaRecoveryCodes)
      .where(this.inRealm(mfaRecoveryCodes, eq(mfaRecoveryCodes.userId, userId), isNull(mfaRecoveryCodes.usedAt)));
    return row?.n ?? 0;
  }

  async removeAll(userId: string): Promise<void> {
    await this.orm.delete(mfaRecoveryCodes).where(this.inRealm(mfaRecoveryCodes, eq(mfaRecoveryCodes.userId, userId)));
  }
}
