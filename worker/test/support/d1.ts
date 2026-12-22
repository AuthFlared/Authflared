import { DatabaseSync } from "node:sqlite";

// Every migration, applied in filename order, so tests run against the real schema and constraints.
const migrations = import.meta.glob("../../../migrations/*.sql", { query: "?raw", import: "default", eager: true });

type Statement = {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[]; success: true; meta: Record<string, never> }>;
  /** Rows as arrays of column values, in column order. Drizzle reads typed selects this way. */
  raw<T extends unknown[]>(): Promise<T[]>;
  run(): Promise<{ success: true; meta: { changes: number } }>;
  /** For batch(): run synchronously, inside the batch's transaction. */
  exec(): { results: unknown[]; changes: number };
};

/** A D1Database look-alike backed by in-memory SQLite. Covers the subset the Worker uses. */
export function createTestDb(): D1Database {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON"); // D1 enforces foreign keys, so the stand-in must too.
  for (const path of Object.keys(migrations).sort()) sqlite.exec(migrations[path]);

  const statement = (sql: string, params: unknown[] = []): Statement => ({
    bind: (...values) => statement(sql, values),
    first: async <T>() => (sqlite.prepare(sql).get(...params) as T | undefined) ?? null,
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...params) as T[], success: true as const, meta: {} }),
    raw: async <T extends unknown[]>() => {
      const prepared = sqlite.prepare(sql);
      prepared.setReturnArrays(true);
      return prepared.all(...params) as unknown as T[];
    },
    run: async () => ({
      success: true as const,
      meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) },
    }),
    exec: () => {
      const prepared = sqlite.prepare(sql);
      // A statement with RETURNING gives its rows back from a batch too, as D1 does.
      if (prepared.columns().length === 0) return { results: [], changes: Number(prepared.run(...params).changes) };
      const results = prepared.all(...params);
      return { results, changes: Number((sqlite.prepare("SELECT changes() AS n").get() as { n: number }).n) };
    },
  });
  // D1's batch() runs its statements in one transaction: all of them take effect, or none do.
  const batch = async (statements: Statement[]) => {
    sqlite.exec("BEGIN");
    try {
      const results = statements.map((item) => {
        const { results: rows, changes } = item.exec();
        return { success: true as const, results: rows, meta: { changes } };
      });
      sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  };
  return { prepare: (sql: string) => statement(sql), batch } as unknown as D1Database;
}
