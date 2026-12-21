import { is, SQL } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import * as schema from "../../src/repositories/schema";
import { createTestDb } from "../support/d1";

// migrations/*.sql is the source of truth; repositories/schema.ts is a hand-written mirror of it. These tests are what keep
// the two honest: a column added in one place and not the other fails here.

type Pragma = { name: string; type: string; notnull: number; dflt_value: string | null; pk: number };

const tables = Object.values(schema)
  .filter((value) => is(value, SQLiteTable))
  .map((table) => getTableConfig(table as SQLiteTable));

const pragma = async (table: string) => {
  const { results } = await createTestDb().prepare(`PRAGMA table_info(${table})`).all<Pragma>();
  return results;
};

/** How a Drizzle default looks as SQLite reports it in PRAGMA table_info. */
const renderDefault = (value: unknown): string => {
  if (is(value as object, SQL)) return "strftime('%s', 'now')";
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return `'${value}'`;
  return `'${JSON.stringify(value)}'`;
};

describe("repositories/schema.ts matches migrations/", () => {
  it("covers every table the migrations create", async () => {
    const { results } = await createTestDb()
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
      )
      .all<{ name: string }>();
    expect(tables.map((table) => table.name).sort()).toEqual(results.map((row) => row.name).sort());
  });

  it.each(tables.map((table) => [table.name, table] as const))(
    "%s: same columns, types, nullability and defaults",
    async (name, config) => {
      const actual = await pragma(name);
      expect(config.columns.map((column) => column.name).sort()).toEqual(actual.map((column) => column.name).sort());
      for (const column of config.columns) {
        const real = actual.find((item) => item.name === column.name)!;
        expect(column.getSQLType().toUpperCase(), `${name}.${column.name} type`).toBe(real.type.toUpperCase());
        if (!real.pk) expect(column.notNull, `${name}.${column.name} not null`).toBe(real.notnull === 1);
        expect(column.hasDefault ? renderDefault(column.default) : null, `${name}.${column.name} default`).toBe(
          real.dflt_value,
        );
      }
    },
  );
});
