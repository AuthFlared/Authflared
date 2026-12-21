import { and, eq, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

/**
 * Base class for every repository that owns realm data. The realm id is fixed at construction. Queries are written with
 * Drizzle, and every WHERE clause starts from `inRealm(table, ...)`, which adds the realm filter, so a forgotten filter is a
 * missing helper call that the architecture test catches rather than a leaked row.
 */
export abstract class ScopedRepository {
  protected readonly orm: ReturnType<typeof drizzle>;

  constructor(
    db: D1Database,
    protected readonly realmId: string,
  ) {
    if (!realmId) throw new Error(`${new.target.name} needs a realm id.`);
    this.orm = drizzle(db);
  }

  /** The condition for "this realm's rows", plus any further conditions. Use it as the whole WHERE of every query. */
  protected inRealm(table: { realmId: SQLiteColumn }, ...conditions: (SQL | undefined)[]): SQL {
    return and(eq(table.realmId, this.realmId), ...conditions) as SQL;
  }
}
