import { asc, count, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { LOGIN_METHODS } from "../domain/login-methods";
import type { CreateRealm, Realm, UpdateRealm } from "../schemas/realm";
import { realms } from "./schema";
import { defined, isUniqueViolation, isoFromSeconds } from "./sql";

type RealmRow = typeof realms.$inferSelect;

export class RealmExistsError extends Error {}

export function toRealm(row: RealmRow): Realm {
  // Columns from the first migration that nothing ever used. They are not part of the API, so they stop here.
  const { allowRegistration, allowedEmailDomains, emailProvider, emailFrom, emailSettings, settings, ...realm } = row;
  // A row may still list a method an earlier version accepted but never had.
  const known = realm.loginMethods.filter((method) => LOGIN_METHODS.includes(method));
  return {
    ...realm,
    loginMethods: known.length > 0 ? known : ["password"],
    createdAt: isoFromSeconds(row.createdAt),
    updatedAt: isoFromSeconds(row.updatedAt),
  };
}

/**
 * Realms are the tenants themselves, so this repository is the one place that is not scoped to a realm:
 * it finds, creates, changes, and deletes realms by name. Everything that belongs to a realm lives in a
 * repository that is constructed with that realm's id (see UserRepository).
 */
export class RealmRepository {
  private readonly orm;

  constructor(db: D1Database) {
    this.orm = drizzle(db);
  }

  async list({ limit, offset }: { limit: number; offset: number }): Promise<{ realms: Realm[]; total: number }> {
    const rows = await this.orm
      .select()
      .from(realms)
      .orderBy(asc(realms.createdAt), asc(realms.name))
      .limit(limit)
      .offset(offset);
    const [counted] = await this.orm.select({ total: count() }).from(realms);
    return { realms: rows.map(toRealm), total: counted?.total ?? 0 };
  }

  async getByName(name: string): Promise<Realm | null> {
    const [row] = await this.orm.select().from(realms).where(eq(realms.name, name));
    return row ? toRealm(row) : null;
  }

  async create(input: CreateRealm): Promise<Realm> {
    try {
      await this.orm.insert(realms).values({ ...input, id: crypto.randomUUID() });
    } catch (error) {
      if (isUniqueViolation(error)) throw new RealmExistsError(input.name);
      throw error;
    }
    return (await this.getByName(input.name))!;
  }

  async update(name: string, patch: UpdateRealm): Promise<Realm | null> {
    const changes = defined(patch);
    if (Object.keys(changes).length > 0) {
      const result = await this.orm.update(realms).set(changes).where(eq(realms.name, name));
      if (result.meta.changes === 0) return null;
    }
    return this.getByName(name);
  }

  /** Deletes the realm. Its users are removed by the ON DELETE CASCADE foreign key. */
  async delete(name: string): Promise<boolean> {
    const result = await this.orm.delete(realms).where(eq(realms.name, name));
    return result.meta.changes > 0;
  }
}
