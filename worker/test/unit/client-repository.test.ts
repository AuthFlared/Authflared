import { describe, expect, it } from "vitest";
import { ClientRepository, NoSecretError } from "../../src/repositories/clients";
import { RealmRepository } from "../../src/repositories/realms";
import { createTestDb } from "../support/d1";

const LIST = { limit: 50, offset: 0 };
const input = (clientId: string, extra: object = {}) => ({
  clientId,
  name: clientId,
  redirectUris: ["https://acme.co/cb"],
  grantTypes: ["authorization_code" as const],
  requirePkce: true,
  ...extra,
});

async function setup() {
  const db = createTestDb();
  const realms = new RealmRepository(db);
  const a = await realms.create({ name: "realm-a", displayName: "A" });
  const b = await realms.create({ name: "realm-b", displayName: "B" });
  return { db, a, b, clientsA: new ClientRepository(db, a.id), clientsB: new ClientRepository(db, b.id) };
}

describe("ClientRepository", () => {
  it("cannot be built without a realm id", () => {
    expect(() => new ClientRepository(createTestDb(), "")).toThrow(/realm id/);
  });

  it("stamps every client it creates with its own realm", async () => {
    const { a, b, clientsA, clientsB } = await setup();
    expect((await clientsA.create(input("one-app"))).client.realmId).toBe(a.id);
    expect((await clientsB.create(input("two-app"))).client.realmId).toBe(b.id);
  });

  it("isolates every operation to its realm", async () => {
    const { clientsA, clientsB } = await setup();
    const mine = (await clientsA.create(input("mine-app"))).client;

    expect(await clientsB.get(mine.id)).toBeNull();
    expect(await clientsB.update(mine.id, { name: "Hijacked" })).toBeNull();
    expect(await clientsB.rotateSecret(mine.id)).toBeNull();
    expect(await clientsB.delete(mine.id)).toBe(false);
    expect((await clientsB.list(LIST)).total).toBe(0);
    expect((await clientsB.summary()).total).toBe(0);

    expect(await clientsA.get(mine.id)).toMatchObject({ name: "mine-app" });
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
    const clients = new ClientRepository(spy, a.id);

    const { client } = await clients.create(input("spy-app"));
    await clients.get(client.id);
    await clients.list({ ...LIST, search: "spy", status: "enabled", protocol: "oidc" });
    await clients.summary();
    await clients.update(client.id, { name: "Spy" });
    await clients.rotateSecret(client.id);
    await clients.delete(client.id);

    expect(seen.length).toBeGreaterThanOrEqual(9);
    for (const sql of seen) expect(sql, sql).toMatch(/\brealm_id\b/);
  });

  it("does not hand the hash back from any method", async () => {
    const { clientsA } = await setup();
    const { client } = await clientsA.create(input("hash-app"));
    const everything = JSON.stringify([
      client,
      await clientsA.get(client.id),
      await clientsA.list(LIST),
      (await clientsA.rotateSecret(client.id))?.client,
    ]);
    expect(everything).not.toMatch(/secret_hash|secretHash/);
  });

  it("refuses to rotate a public client's secret", async () => {
    const { clientsA } = await setup();
    const { client } = await clientsA.create(input("spa-app", { type: "public" }));
    await expect(clientsA.rotateSecret(client.id)).rejects.toBeInstanceOf(NoSecretError);
  });
});
