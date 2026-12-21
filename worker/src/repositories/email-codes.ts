import { and, eq, gt, lt, lte, sql } from "drizzle-orm";
import { sha256Hex } from "../lib/secret";
import { emailCodes } from "./schema";
import { ScopedRepository } from "./scoped";

const nowSeconds = () => Math.floor(Date.now() / 1000);

export type IssueEmailCode = {
  token: string; // the login-session token of this sign-in attempt
  email: string;
  userId: string | null; // null: nobody to send to, but the attempt looks the same
  codeHash: string;
  ttlSeconds: number;
  resendAfterSeconds: number;
  maxSends: number;
};
/** `sent` the code was stored (and should be emailed); `cooldown` a code went out a moment ago; `limit` this attempt has used all its sends. */
export type IssueResult = "sent" | "cooldown" | "limit";

/**
 * The code emailed to someone signing in, kept until it is used, expires, or is guessed wrong too often. Tied to one login
 * session, so it also disappears with it.
 */
export class EmailCodeRepository extends ScopedRepository {
  /** What this attempt has already used, to tell the person why a resend was refused. */
  async usage(token: string): Promise<{ sends: number; lastSentAt: number } | null> {
    const [row] = await this.orm
      .select({ sends: emailCodes.sends, lastSentAt: emailCodes.lastSentAt })
      .from(emailCodes)
      .where(this.inRealm(emailCodes, eq(emailCodes.id, await sha256Hex(token))));
    return row ?? null;
  }

  /**
   * Stores a new code for this attempt, replacing the previous one and resetting its wrong-guess count, unless the resend limits
   * say no. The limits are checked in the same statement that writes, so parallel requests cannot all get past them.
   */
  async issue(input: IssueEmailCode, now = nowSeconds()): Promise<IssueResult> {
    const id = await sha256Hex(input.token);
    await this.orm.delete(emailCodes).where(this.inRealm(emailCodes, lte(emailCodes.expiresAt, now)));
    const written = await this.orm
      .insert(emailCodes)
      .values({
        id,
        realmId: this.realmId,
        email: input.email,
        userId: input.userId,
        codeHash: input.codeHash,
        expiresAt: now + input.ttlSeconds,
        lastSentAt: now,
      })
      .onConflictDoUpdate({
        target: emailCodes.id,
        set: {
          email: input.email,
          userId: input.userId,
          codeHash: input.codeHash,
          expiresAt: now + input.ttlSeconds,
          failures: 0,
          sends: sql`${emailCodes.sends} + 1`,
          lastSentAt: now,
        },
        setWhere: and(
          eq(emailCodes.realmId, this.realmId),
          lt(emailCodes.sends, input.maxSends),
          lte(emailCodes.lastSentAt, now - input.resendAfterSeconds),
        ),
      })
      .returning({ id: emailCodes.id });
    if (written.length === 1) return "sent";
    const used = await this.usage(input.token);
    return used && used.sends >= input.maxSends ? "limit" : "cooldown";
  }

  /**
   * Charges one guess to this attempt BEFORE the code is compared, in one statement, and returns what to compare against. Null when
   * there is no live code or its guesses are used up. Parallel guesses therefore share the same few attempts.
   */
  async reserveGuess(
    token: string,
    maxFailures: number,
    now = nowSeconds(),
  ): Promise<{ userId: string | null; email: string; codeHash: string } | null> {
    const [row] = await this.orm
      .update(emailCodes)
      .set({ failures: sql`${emailCodes.failures} + 1` })
      .where(
        this.inRealm(
          emailCodes,
          eq(emailCodes.id, await sha256Hex(token)),
          lt(emailCodes.failures, maxFailures),
          gt(emailCodes.expiresAt, now),
        ),
      )
      .returning({ userId: emailCodes.userId, email: emailCodes.email, codeHash: emailCodes.codeHash });
    return row ?? null;
  }

  /** Spends the code. True for exactly one caller: the one whose delete removed the row. */
  async consume(token: string, codeHash: string): Promise<boolean> {
    const removed = await this.orm
      .delete(emailCodes)
      .where(this.inRealm(emailCodes, eq(emailCodes.id, await sha256Hex(token)), eq(emailCodes.codeHash, codeHash)))
      .returning({ id: emailCodes.id });
    return removed.length === 1;
  }
}
