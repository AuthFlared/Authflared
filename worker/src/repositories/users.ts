import { and, count, desc, eq, getTableColumns, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { CreateUser, UpdateUser, User, UserListFilter, UserSummary } from "../schemas/user";
import { users } from "./schema";
import { ScopedRepository } from "./scoped";
import { defined, isUniqueViolation, isoFromSeconds } from "./sql";

export class UserExistsError extends Error {}

// Everything a User exposes. The password hash and lockout columns are deliberately absent: only findForLogin and
// getForSecondStep read them.
const {
  passwordHash: _hash,
  passwordUpdatedAt: _updated,
  failedLoginCount: _failed,
  lockedUntil: _locked,
  ...publicColumns
} = getTableColumns(users);
const USER_COLUMNS = { ...publicColumns, hasPassword: sql<number>`(${users.passwordHash} IS NOT NULL)` };
type UserRow = Omit<
  typeof users.$inferSelect,
  "passwordHash" | "passwordUpdatedAt" | "failedLoginCount" | "lockedUntil"
> & {
  hasPassword: number;
};

const toUser = (row: UserRow): User => ({
  id: row.id,
  realmId: row.realmId,
  email: row.email,
  emailVerified: row.emailVerified,
  displayName: row.displayName,
  status: row.status,
  mfaEnrolled: row.mfaEnrolled,
  hasPassword: row.hasPassword === 1,
  lastActiveAt: row.lastActiveAt === null ? null : isoFromSeconds(row.lastActiveAt),
  attributes: row.attributes,
  createdAt: isoFromSeconds(row.createdAt),
  updatedAt: isoFromSeconds(row.updatedAt),
});

const nowSeconds = () => Math.floor(Date.now() / 1000);

const defaultDisplayName = (email: string) => email.split("@")[0] || email;

/** The failed-attempt count after one more failure: a lock that has already expired starts the count again from one. */
const nextFailureCount = (now: number) =>
  sql`CASE WHEN ${users.lockedUntil} IS NOT NULL AND ${users.lockedUntil} <= ${now} THEN 1 ELSE ${users.failedLoginCount} + 1 END`;

/**
 * Every user operation, for exactly one realm. See ScopedRepository: the realm id is fixed at construction and
 * every query filters on it, and the input types have no realmId field.
 */
export class UserRepository extends ScopedRepository {
  async get(id: string): Promise<User | null> {
    const [row] = await this.orm
      .select(USER_COLUMNS)
      .from(users)
      .where(this.inRealm(users, eq(users.id, id)));
    return row ? toUser(row) : null;
  }

  /** Several people at once, for screens that show who a row belongs to. Unknown ids are simply absent. */
  async getMany(ids: string[]): Promise<User[]> {
    if (ids.length === 0) return [];
    const rows = await this.orm
      .select(USER_COLUMNS)
      .from(users)
      .where(this.inRealm(users, inArray(users.id, ids)));
    return rows.map(toUser);
  }

  async list(filter: UserListFilter): Promise<{ users: User[]; total: number }> {
    const where = this.filter(filter);
    const rows = await this.orm
      .select(USER_COLUMNS)
      .from(users)
      .where(where)
      .orderBy(desc(users.createdAt), desc(users.id))
      .limit(filter.limit)
      .offset(filter.offset);
    const [counted] = await this.orm.select({ total: count() }).from(users).where(where);
    return { users: rows.map(toUser), total: counted?.total ?? 0 };
  }

  async summary(): Promise<UserSummary> {
    const [row] = await this.orm
      .select({
        total: count(),
        active: sql<number>`COALESCE(SUM(${users.status} = 'active'), 0)`,
        invited: sql<number>`COALESCE(SUM(${users.status} = 'invited'), 0)`,
        disabled: sql<number>`COALESCE(SUM(${users.status} = 'disabled'), 0)`,
        mfaEnrolled: sql<number>`COALESCE(SUM(${users.mfaEnrolled}), 0)`,
      })
      .from(users)
      .where(this.inRealm(users));
    return row ?? { total: 0, active: 0, invited: 0, disabled: 0, mfaEnrolled: 0 };
  }

  async create(input: CreateUser): Promise<User> {
    const id = crypto.randomUUID();
    try {
      await this.orm.insert(users).values({
        ...input,
        displayName: input.displayName ?? defaultDisplayName(input.email),
        id,
        realmId: this.realmId,
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new UserExistsError(input.email);
      throw error;
    }
    return (await this.get(id))!;
  }

  async update(id: string, patch: UpdateUser): Promise<User | null> {
    const changes = defined(patch);
    if (Object.keys(changes).length > 0) {
      try {
        const result = await this.orm
          .update(users)
          .set(changes)
          .where(this.inRealm(users, eq(users.id, id)));
        if (result.meta.changes === 0) return null;
      } catch (error) {
        if (isUniqueViolation(error)) throw new UserExistsError(patch.email ?? "");
        throw error;
      }
    }
    return this.get(id);
  }

  /** What the sign-in flow needs. The only method that reads the password hash. */
  async findForLogin(
    email: string,
  ): Promise<{ user: User; passwordHash: string | null; lockedUntil: number | null } | null> {
    const [row] = await this.orm
      .select({ ...USER_COLUMNS, passwordHash: users.passwordHash, lockedUntil: users.lockedUntil })
      .from(users)
      .where(this.inRealm(users, eq(users.email, email.trim().toLowerCase())));
    return row ? { user: toUser(row), passwordHash: row.passwordHash, lockedUntil: row.lockedUntil } : null;
  }

  /** For the second sign-in step: the user (to check they are still active) and whether the account is locked right now. */
  async getForSecondStep(id: string): Promise<{ user: User; lockedUntil: number | null } | null> {
    const [row] = await this.orm
      .select({ ...USER_COLUMNS, lockedUntil: users.lockedUntil })
      .from(users)
      .where(this.inRealm(users, eq(users.id, id)));
    return row ? { user: toUser(row), lockedUntil: row.lockedUntil } : null;
  }

  /** Stores an already-hashed password and clears any lockout. */
  async setPassword(id: string, passwordHash: string): Promise<boolean> {
    const result = await this.orm
      .update(users)
      .set({ passwordHash, passwordUpdatedAt: nowSeconds(), failedLoginCount: 0, lockedUntil: null })
      .where(this.inRealm(users, eq(users.id, id)));
    return result.meta.changes > 0;
  }

  /**
   * Stores a new password for an active person and clears any lockout, in one statement so a reset link cannot revive an
   * account that was disabled (or never activated) after the link was issued. False when nobody matched.
   */
  async resetPassword(id: string, passwordHash: string, now = nowSeconds()): Promise<boolean> {
    const result = await this.orm
      .update(users)
      .set({ passwordHash, passwordUpdatedAt: now, failedLoginCount: 0, lockedUntil: null })
      .where(this.inRealm(users, eq(users.id, id), eq(users.status, "active")));
    return result.meta.changes > 0;
  }

  /**
   * Sets the first password for someone who was invited and has never signed in, and activates them (the link they followed
   * was sent to their address, so it is verified). Does nothing for anyone else: an active, disabled, or already-used
   * account is never changed through an invitation.
   */
  async activateWithPassword(id: string, passwordHash: string, now = nowSeconds()): Promise<boolean> {
    const result = await this.orm
      .update(users)
      .set({
        passwordHash,
        passwordUpdatedAt: now,
        failedLoginCount: 0,
        lockedUntil: null,
        status: "active",
        emailVerified: true,
      })
      .where(this.inRealm(users, eq(users.id, id), eq(users.status, "invited"), isNull(users.lastActiveAt)));
    return result.meta.changes > 0;
  }

  /** Counts a wrong password and locks the account for `lockSeconds` once `maxAttempts` is reached. A lock that has
   *  expired starts the count again from one. */
  async recordFailedLogin(id: string, maxAttempts: number, lockSeconds: number, now = nowSeconds()): Promise<void> {
    const failures = nextFailureCount(now);
    await this.orm
      .update(users)
      .set({
        failedLoginCount: failures,
        lockedUntil: sql`CASE WHEN (${failures}) >= ${maxAttempts} THEN ${now + lockSeconds} ELSE NULL END`,
      })
      .where(this.inRealm(users, eq(users.id, id)));
  }

  /**
   * Charges one sign-in attempt to the account BEFORE the code is checked, in one statement: returns false (and charges nothing) when
   * the account is locked, otherwise counts the attempt and locks the account when this was the `maxAttempts`th. Because the charge
   * comes first, any number of parallel requests share the same few attempts; a success resets the count (recordSuccessfulLogin).
   */
  async reserveAttempt(id: string, maxAttempts: number, lockSeconds: number, now = nowSeconds()): Promise<boolean> {
    const failures = nextFailureCount(now);
    const rows = await this.orm
      .update(users)
      .set({
        failedLoginCount: failures,
        lockedUntil: sql`CASE WHEN (${failures}) >= ${maxAttempts} THEN ${now + lockSeconds} ELSE NULL END`,
      })
      .where(this.inRealm(users, eq(users.id, id), or(isNull(users.lockedUntil), lte(users.lockedUntil, now))))
      .returning({ id: users.id });
    // Not meta.changes: the users_touch_updated_at trigger's own UPDATE is counted too on remote D1 (2 for one row), which made
    // every reservation look refused and ended each second step on its first code as "account locked".
    return rows.length === 1;
  }

  async recordSuccessfulLogin(id: string, now = nowSeconds()): Promise<void> {
    await this.orm
      .update(users)
      .set({ failedLoginCount: 0, lockedUntil: null, lastActiveAt: now })
      .where(this.inRealm(users, eq(users.id, id)));
  }

  /** Mirrors whether the user has a confirmed second factor (the factor row is the source of truth; this is for lists and counts). */
  async setMfaEnrolled(id: string, enrolled: boolean): Promise<void> {
    await this.orm
      .update(users)
      .set({ mfaEnrolled: enrolled })
      .where(this.inRealm(users, eq(users.id, id)));
  }

  /** Marks the user as no longer enrolled, so they must enroll again at next sign-in. */
  async resetMfa(id: string): Promise<User | null> {
    const result = await this.orm
      .update(users)
      .set({ mfaEnrolled: false })
      .where(this.inRealm(users, eq(users.id, id)));
    return result.meta.changes === 0 ? null : this.get(id);
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.orm.delete(users).where(this.inRealm(users, eq(users.id, id)));
    return result.meta.changes > 0;
  }

  // WHERE clause shared by list and count. `instr` rather than LIKE: D1 rejects LIKE patterns over 50 bytes,
  // and instr also avoids having to escape % and _ in what the administrator typed.
  private filter(filter: Pick<UserListFilter, "search" | "status">) {
    const term = filter.search?.trim().toLowerCase();
    return this.inRealm(
      users,
      filter.status ? eq(users.status, filter.status) : undefined,
      term ? sql`(instr(${users.email}, ${term}) > 0 OR instr(lower(${users.displayName}), ${term}) > 0)` : undefined,
    );
  }
}
