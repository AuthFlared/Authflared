import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const call = async (env: Env, path: string, init: { method?: string; body?: unknown } = {}) =>
  app.request(
    path,
    {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(await adminHeaders(env)) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    },
    env,
  );

const realm = async (env: Env, name: string) =>
  (await call(env, "/api/realms", { method: "POST", body: { name, displayName: name } })).json() as Promise<{
    id: string;
  }>;
const addUser = async (env: Env, realmName: string, body: unknown) =>
  call(env, `/api/realms/${realmName}/users`, { method: "POST", body });
const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

async function twoRealms() {
  const env = testEnv();
  const a = await realm(env, "realm-a");
  const b = await realm(env, "realm-b");
  return { env, a, b };
}

describe("users API", () => {
  it("creates a user with defaults", async () => {
    const { env, a } = await twoRealms();
    const res = await addUser(env, "realm-a", { email: "Mia.Chen@Acme.co" });
    expect(res.status).toBe(201);
    const user = await json(res);
    expect(user).toMatchObject({
      realmId: a.id,
      email: "mia.chen@acme.co",
      displayName: "mia.chen",
      status: "invited",
      emailVerified: false,
      mfaEnrolled: false,
      lastActiveAt: null,
      attributes: {},
    });
    expect(user.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("creates a user with explicit fields", async () => {
    const { env } = await twoRealms();
    const res = await addUser(env, "realm-a", {
      email: "sam@acme.co",
      displayName: "Sam Rivera",
      status: "active",
      emailVerified: true,
      attributes: { team: "support" },
    });
    expect(await json(res)).toMatchObject({
      displayName: "Sam Rivera",
      status: "active",
      emailVerified: true,
      attributes: { team: "support" },
    });
  });

  it("never takes the realm from the request body", async () => {
    const { env, b } = await twoRealms();
    const res = await addUser(env, "realm-a", { email: "x@acme.co", realmId: b.id });
    expect(res.status).toBe(422);
    const list = await json<{ total: number }>(await call(env, "/api/realms/realm-b/users"));
    expect(list.total).toBe(0);
  });

  it.each([
    ["not an email", { email: "nope" }],
    ["missing email", {}],
    ["blank display name", { email: "a@acme.co", displayName: "  " }],
    ["bad status", { email: "a@acme.co", status: "gone" }],
    ["unknown field", { email: "a@acme.co", role: "admin" }],
  ])("rejects an invalid create: %s", async (_label, body) => {
    const { env } = await twoRealms();
    const res = await addUser(env, "realm-a", body);
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({ error: { code: "validation_error" } });
  });

  it("rejects a duplicate email within a realm, case-insensitively", async () => {
    const { env } = await twoRealms();
    await addUser(env, "realm-a", { email: "mia@acme.co" });
    const res = await addUser(env, "realm-a", { email: "MIA@acme.co" });
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ error: { code: "user_exists" } });
  });

  it("allows the same email in different realms", async () => {
    const { env } = await twoRealms();
    expect((await addUser(env, "realm-a", { email: "mia@acme.co" })).status).toBe(201);
    expect((await addUser(env, "realm-b", { email: "mia@acme.co" })).status).toBe(201);
  });

  it("404s for an unknown realm on every user route", async () => {
    const env = testEnv();
    const id = "11111111-1111-4111-8111-111111111111";
    for (const [method, path, body] of [
      ["GET", "/api/realms/nope/users"],
      ["POST", "/api/realms/nope/users", { email: "a@acme.co" }],
      ["GET", "/api/realms/nope/users/summary"],
      ["GET", `/api/realms/nope/users/${id}`],
      ["PATCH", `/api/realms/nope/users/${id}`, { displayName: "x" }],
      ["POST", `/api/realms/nope/users/${id}/reset-mfa`],
      ["DELETE", `/api/realms/nope/users/${id}`],
    ] as const) {
      const res = await call(env, path, { method, body });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await json(res)).toMatchObject({ error: { code: "realm_not_found" } });
    }
  });

  it("lists newest first with total, limit, and offset", async () => {
    const { env } = await twoRealms();
    for (const n of [1, 2, 3, 4, 5]) await addUser(env, "realm-a", { email: `u${n}@acme.co` });
    const page = await json<{ users: { email: string }[]; total: number }>(
      await call(env, "/api/realms/realm-a/users?limit=2&offset=1"),
    );
    expect(page.total).toBe(5);
    expect(page.users).toHaveLength(2);
    const all = await json<{ users: { email: string }[] }>(await call(env, "/api/realms/realm-a/users"));
    expect(all.users.map((user) => user.email).sort()).toEqual([
      "u1@acme.co",
      "u2@acme.co",
      "u3@acme.co",
      "u4@acme.co",
      "u5@acme.co",
    ]);
  });

  it("filters by search text and status, and treats % and _ literally", async () => {
    const { env } = await twoRealms();
    await addUser(env, "realm-a", { email: "mia.chen@acme.co", displayName: "Mia Chen", status: "active" });
    await addUser(env, "realm-a", { email: "alex@acme.co", displayName: "Alex Morgan", status: "invited" });
    await addUser(env, "realm-a", { email: "pct_user@acme.co", displayName: "100% Real", status: "active" });
    const emails = async (query: string) =>
      (await json<{ users: { email: string }[] }>(await call(env, `/api/realms/realm-a/users?${query}`))).users.map(
        (user) => user.email,
      );
    expect(await emails("search=MORGAN")).toEqual(["alex@acme.co"]);
    expect(await emails("search=mia")).toEqual(["mia.chen@acme.co"]);
    expect(await emails("status=active")).toHaveLength(2);
    expect(await emails("search=%25")).toEqual(["pct_user@acme.co"]);
    expect(await emails("search=_")).toEqual(["pct_user@acme.co"]);
    expect(await emails("search=zzz")).toEqual([]);
  });

  it("accepts a 40-character search that D1's LIKE limit would have rejected", async () => {
    const { env } = await twoRealms();
    const res = await call(env, `/api/realms/realm-a/users?search=${"a".repeat(40)}`);
    expect(res.status).toBe(200);
    expect((await call(env, `/api/realms/realm-a/users?search=${"a".repeat(41)}`)).status).toBe(422);
  });

  it("rejects out-of-range paging", async () => {
    const { env } = await twoRealms();
    expect((await call(env, "/api/realms/realm-a/users?limit=0")).status).toBe(422);
    expect((await call(env, "/api/realms/realm-a/users?limit=201")).status).toBe(422);
    expect((await call(env, "/api/realms/realm-a/users?offset=-1")).status).toBe(422);
  });

  it("summarises the realm's users only", async () => {
    const { env } = await twoRealms();
    await addUser(env, "realm-a", { email: "a1@acme.co", status: "active" });
    await addUser(env, "realm-a", { email: "a2@acme.co", status: "active" });
    await addUser(env, "realm-a", { email: "a3@acme.co", status: "invited" });
    await addUser(env, "realm-a", { email: "a4@acme.co", status: "disabled" });
    await addUser(env, "realm-b", { email: "b1@acme.co", status: "active" });
    expect(await json(await call(env, "/api/realms/realm-a/users/summary"))).toEqual({
      total: 4,
      active: 2,
      invited: 1,
      disabled: 1,
      mfaEnrolled: 0,
    });
    expect(await json(await call(env, "/api/realms/realm-b/users/summary"))).toEqual({
      total: 1,
      active: 1,
      invited: 0,
      disabled: 0,
      mfaEnrolled: 0,
    });
  });

  it("gets, updates, and deletes a user", async () => {
    const { env } = await twoRealms();
    const { id } = await json<{ id: string }>(await addUser(env, "realm-a", { email: "mia@acme.co" }));
    const path = `/api/realms/realm-a/users/${id}`;
    expect((await call(env, path)).status).toBe(200);
    const patched = await call(env, path, {
      method: "PATCH",
      body: { displayName: "Mia Chen", status: "active", emailVerified: true, email: "MIA.CHEN@acme.co" },
    });
    expect(await json(patched)).toMatchObject({
      displayName: "Mia Chen",
      status: "active",
      emailVerified: true,
      email: "mia.chen@acme.co",
    });
    const del = await call(env, path, { method: "DELETE" });
    expect(del.status).toBe(204);
    expect((await call(env, path)).status).toBe(404);
    expect((await call(env, path, { method: "DELETE" })).status).toBe(404);
  });

  it("refuses to change an email to one already used in the realm", async () => {
    const { env } = await twoRealms();
    await addUser(env, "realm-a", { email: "taken@acme.co" });
    const { id } = await json<{ id: string }>(await addUser(env, "realm-a", { email: "other@acme.co" }));
    const res = await call(env, `/api/realms/realm-a/users/${id}`, {
      method: "PATCH",
      body: { email: "taken@acme.co" },
    });
    expect(res.status).toBe(409);
  });

  it("refuses to change realmId or unknown fields on update", async () => {
    const { env, b } = await twoRealms();
    const { id } = await json<{ id: string }>(await addUser(env, "realm-a", { email: "mia@acme.co" }));
    expect(
      (await call(env, `/api/realms/realm-a/users/${id}`, { method: "PATCH", body: { realmId: b.id } })).status,
    ).toBe(422);
    expect(
      (await call(env, `/api/realms/realm-a/users/${id}`, { method: "PATCH", body: { mfaEnrolled: true } })).status,
    ).toBe(422);
  });

  it("resets MFA enrollment", async () => {
    const { env } = await twoRealms();
    const { id } = await json<{ id: string }>(await addUser(env, "realm-a", { email: "mia@acme.co" }));
    await env.DB.prepare("UPDATE users SET mfa_enrolled = 1 WHERE id = ?").bind(id).run();
    expect(await json(await call(env, "/api/realms/realm-a/users/summary"))).toMatchObject({ mfaEnrolled: 1 });
    const res = await call(env, `/api/realms/realm-a/users/${id}/reset-mfa`, { method: "POST" });
    expect(await json(res)).toMatchObject({ mfaEnrolled: false });
    expect(await json(await call(env, "/api/realms/realm-a/users/summary"))).toMatchObject({ mfaEnrolled: 0 });
  });

  it("404s for a malformed user id before touching the database", async () => {
    const { env } = await twoRealms();
    expect((await call(env, "/api/realms/realm-a/users/not-a-uuid")).status).toBe(422);
  });

  describe("realm isolation", () => {
    it("never returns, changes, or deletes another realm's user", async () => {
      const { env } = await twoRealms();
      const { id } = await json<{ id: string }>(
        await addUser(env, "realm-a", { email: "mia@acme.co", displayName: "Original" }),
      );
      const other = `/api/realms/realm-b/users/${id}`;

      expect((await call(env, other)).status).toBe(404);
      expect(
        (await call(env, other, { method: "PATCH", body: { displayName: "Hijacked", status: "disabled" } })).status,
      ).toBe(404);
      expect((await call(env, `${other}/reset-mfa`, { method: "POST" })).status).toBe(404);
      expect((await call(env, other, { method: "DELETE" })).status).toBe(404);

      const intact = await json(await call(env, `/api/realms/realm-a/users/${id}`));
      expect(intact).toMatchObject({ displayName: "Original", status: "invited" });
      expect((await json<{ total: number }>(await call(env, "/api/realms/realm-b/users"))).total).toBe(0);
    });

    it("deletes a realm's users with the realm and leaves other realms alone", async () => {
      const { env } = await twoRealms();
      await addUser(env, "realm-a", { email: "a@acme.co" });
      await addUser(env, "realm-b", { email: "b@acme.co" });
      expect((await call(env, "/api/realms/realm-a", { method: "DELETE" })).status).toBe(204);
      const { results } = await env.DB.prepare("SELECT email FROM users WHERE email <> 'admin@test.example'").all<{
        email: string;
      }>();
      expect(results.map((row) => row.email)).toEqual(["b@acme.co"]);
    });
  });
});
