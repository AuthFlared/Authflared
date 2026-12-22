import { count, desc, eq, gt, lte } from "drizzle-orm";
import { randomToken, sha256Hex } from "../lib/secret";
import { ssoSessions } from "./schema";
import { isoFromSeconds } from "./sql";
import { ScopedRepository } from "./scoped";

/** What a live single sign-on session says about the person who has it. */
export type SsoSession = { userId: string; authTime: number; mfa: boolean };

/** A live session as an administrator sees it. `id` is the stored SHA-256, which cannot be used as a cookie. */
export type SessionSummary = {
  id: string;
  userId: string;
  mfa: boolean;
  startedAt: string;
  lastSeenAt: string;
  expiresAt: string;
};

const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * Single sign-on sessions: the browser holds a random token in a cookie, the database holds only its SHA-256. A session ends
 * when it has been idle for the realm's idle timeout, when the realm's maximum lifetime has passed, or when it is deleted
 * (sign-out, a password change, a reset second factor).
 */
export class SsoSessionRepository extends ScopedRepository {
  /** Starts a session for a person who has just proved who they are, and returns the token for their cookie. */
  async create(
    input: { userId: string; mfa: boolean },
    maxLifetimeSeconds: number,
    now = nowSeconds(),
  ): Promise<string> {
    const token = randomToken(32);
    await this.purgeExpired(now);
    await this.orm.insert(ssoSessions).values({
      id: await sha256Hex(token),
      realmId: this.realmId,
      userId: input.userId,
      authTime: now,
      mfa: input.mfa,
      lastSeenAt: now,
      expiresAt: now + maxLifetimeSeconds,
    });
    return token;
  }

  /**
   * Looks the session up and keeps it alive, in one statement: it only matches a session that has not passed its maximum
   * lifetime and has not been idle for `idleSeconds`, so two requests cannot disagree about whether it is still valid.
   * Null for an unknown, expired, idle or other-realm token.
   */
  async touch(token: string, idleSeconds: number, now = nowSeconds()): Promise<SsoSession | null> {
    const [row] = await this.orm
      .update(ssoSessions)
      .set({ lastSeenAt: now })
      .where(
        this.inRealm(
          ssoSessions,
          eq(ssoSessions.id, await sha256Hex(token)),
          gt(ssoSessions.expiresAt, now),
          gt(ssoSessions.lastSeenAt, now - idleSeconds),
        ),
      )
      .returning({ userId: ssoSessions.userId, authTime: ssoSessions.authTime, mfa: ssoSessions.mfa });
    return row ?? null;
  }

  /** Ends this session and says whose it was (null if it was unknown or already over), so the caller can finish signing them out. */
  async end(token: string): Promise<string | null> {
    const [row] = await this.orm
      .delete(ssoSessions)
      .where(this.inRealm(ssoSessions, eq(ssoSessions.id, await sha256Hex(token))))
      .returning({ userId: ssoSessions.userId });
    return row?.userId ?? null;
  }

  async delete(token: string): Promise<void> {
    await this.orm.delete(ssoSessions).where(this.inRealm(ssoSessions, eq(ssoSessions.id, await sha256Hex(token))));
  }

  /** Ends every session a person has in this realm, on every browser. */
  async deleteForUser(userId: string): Promise<void> {
    await this.orm.delete(ssoSessions).where(this.inRealm(ssoSessions, eq(ssoSessions.userId, userId)));
  }

  async purgeExpired(now = nowSeconds()): Promise<void> {
    await this.orm.delete(ssoSessions).where(this.inRealm(ssoSessions, lte(ssoSessions.expiresAt, now)));
  }

  /** Sessions that are still valid (inside both clocks), newest sign-in first. */
  async listActive(
    idleSeconds: number,
    page: { limit: number; offset: number },
    now = nowSeconds(),
  ): Promise<{ sessions: SessionSummary[]; total: number }> {
    const where = this.inRealm(
      ssoSessions,
      gt(ssoSessions.expiresAt, now),
      gt(ssoSessions.lastSeenAt, now - idleSeconds),
    );
    const rows = await this.orm
      .select()
      .from(ssoSessions)
      .where(where)
      .orderBy(desc(ssoSessions.authTime), desc(ssoSessions.id))
      .limit(page.limit)
      .offset(page.offset);
    const [counted] = await this.orm.select({ total: count() }).from(ssoSessions).where(where);
    return {
      sessions: rows.map((row) => ({
        id: row.id,
        userId: row.userId,
        mfa: row.mfa,
        startedAt: isoFromSeconds(row.authTime),
        lastSeenAt: isoFromSeconds(row.lastSeenAt),
        expiresAt: isoFromSeconds(row.expiresAt),
      })),
      total: counted?.total ?? 0,
    };
  }

  /** Whose session it is. `id` is the stored one, which cannot be used to sign in. */
  async userOf(id: string): Promise<string | null> {
    const [row] = await this.orm
      .select({ userId: ssoSessions.userId })
      .from(ssoSessions)
      .where(this.inRealm(ssoSessions, eq(ssoSessions.id, id)));
    return row?.userId ?? null;
  }

  /** Ends one session by its id (what listActive returns). False when it is unknown or already over. */
  async revoke(id: string): Promise<boolean> {
    const rows = await this.orm
      .delete(ssoSessions)
      .where(this.inRealm(ssoSessions, eq(ssoSessions.id, id)))
      .returning({ id: ssoSessions.id });
    return rows.length > 0;
  }
}
