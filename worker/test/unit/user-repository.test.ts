import { describe, expect, it } from "vitest";
import { RealmRepository } from "../../src/repositories/realms";
import { UserRepository } from "../../src/repositories/users";
import { createTestDb } from "../support/d1";

const LIST = { limit: 50, offset: 0 };

async function setup() {
  const db = createTestDb();
  const realms = new RealmRepository(db);
  const a = await realms.create({ name: "realm-a", displayName: "A" });
  const b = await realms.create({ name: "realm-b", displayName: "B" });
  return { db, a, b, usersA: new UserRepository(db, a.id), usersB: new UserRepository(db, b.id) };
}

describe("UserRepository", () => {
  it("cannot be built without a realm id", () => {
    expect(() => new UserRepository(createTestDb(), "")).toThrow(/realm id/);
  });

  it("stamps every user it creates with its own realm", async () => {
    const { a, b, usersA, usersB } = await setup();
    expect((await usersA.create({ email: "x@acme.co" })).realmId).toBe(a.id);
    expect((await usersB.create({ email: "y@acme.co" })).realmId).toBe(b.id);
  });

  it("isolates every operation to its realm", async () => {
    const { usersA, usersB } = await setup();
    const mine = await usersA.create({ email: "mia@acme.co", displayName: "Mia" });

    expect(await usersB.get(mine.id)).toBeNull();
    expect(await usersB.update(mine.id, { displayName: "Hijacked" })).toBeNull();
    expect(await usersB.resetMfa(mine.id)).toBeNull();
    expect(await usersB.delete(mine.id)).toBe(false);
    expect((await usersB.list(LIST)).total).toBe(0);
    expect((await usersB.summary()).total).toBe(0);

    expect(await usersA.get(mine.id)).toMatchObject({ displayName: "Mia" });
    expect((await usersA.list(LIST)).total).toBe(1);
  });

  it("scopes search and status filters to the realm", async () => {
    const { usersA, usersB } = await setup();
    await usersA.create({ email: "same@acme.co", status: "active" });
    await usersB.create({ email: "same@acme.co", status: "active" });
    expect((await usersA.list({ ...LIST, search: "same", status: "active" })).users).toHaveLength(1);
    expect((await usersB.list({ ...LIST, search: "same" })).users).toHaveLength(1);
  });

  it("prepares only SQL that mentions realm_id", async () => {
    const { db, a } = await setup();
    const seen: string[] = [];
    const spy = {
      prepare: (sql: string) => {
        seen.push(sql);
        return db.prepare(sql);
      },
    } as unknown as D1Database;
    const users = new UserRepository(spy, a.id);

    const created = await users.create({ email: "mia@acme.co" });
    await users.get(created.id);
    await users.list({ ...LIST, search: "mia", status: "invited" });
    await users.summary();
    await users.update(created.id, { displayName: "Mia", status: "active" });
    await users.resetMfa(created.id);
    await users.delete(created.id);

    expect(seen.length).toBeGreaterThanOrEqual(8);
    for (const sql of seen) expect(sql, sql).toMatch(/\brealm_id\b/);
  });
});
