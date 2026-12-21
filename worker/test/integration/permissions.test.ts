import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const FORM = "application/x-www-form-urlencoded";
const READ = "com.example.inspections.read-inspections:all";

const api = async (env: Env, path: string, init: { method?: string; body?: unknown } = {}) =>
  app.request(
    path,
    {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(await adminHeaders(env)) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    },
    env,
  );
const json = async <T = Record<string, any>>(res: Response) => (await res.json()) as T;
const basic = (id: string, secret: string) => `Basic ${btoa(`${id}:${secret}`)}`;
const claimsOf = (jwt: string) => JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));

/** Realms acme and beta, each with an "hr" role; a service client in acme allowed permissions:read. */
async function setup() {
  const env = testEnv();
  for (const name of ["acme", "beta"])
    await api(env, "/api/realms", { method: "POST", body: { name, displayName: name } });
  const role = async (realm: string, name: string) =>
    (await json<{ id: string }>(await api(env, `/api/realms/${realm}/roles`, { method: "POST", body: { name } }))).id;
  const hr = await role("acme", "hr");
  const ops = await role("acme", "ops");
  const betaHr = await role("beta", "hr");
  const makeService = async (realm: string, clientId: string, scopes: string[]) => {
    const created = await json<{ client: { id: string }; secret: string }>(
      await api(env, `/api/realms/${realm}/clients`, {
        method: "POST",
        body: { clientId, name: clientId, grantTypes: ["client_credentials"] },
      }),
    );
    await env.DB.prepare("UPDATE clients SET service_scopes = ? WHERE id = ?")
      .bind(JSON.stringify(scopes), created.client.id)
      .run();
    return created;
  };
  const reader = await makeService("acme", "lib-reader", ["permissions:read"]);
  const inviter = await makeService("acme", "inviter", ["users:invite"]);
  const token = async (realm: string, clientId: string, secret: string, scope: string) =>
    app.request(
      `${ORIGIN}/realms/${realm}/oauth/token`,
      {
        method: "POST",
        headers: { "content-type": FORM, authorization: basic(clientId, secret) },
        body: new URLSearchParams({ grant_type: "client_credentials", scope }),
      },
      env,
    );
  const readerToken = async () =>
    (await json<{ access_token: string }>(await token("acme", "lib-reader", reader.secret, "permissions:read")))
      .access_token;
  const resolve = async (realm: string, bearer: string | null, body: unknown) =>
    app.request(
      `${ORIGIN}/realms/${realm}/permissions/resolve`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
        body: JSON.stringify(body),
      },
      env,
    );
  return { env, hr, ops, betaHr, reader, inviter, token, readerToken, resolve };
}
const setPerms = (env: Env, realm: string, roleId: string, permissions: string[]) =>
  api(env, `/api/realms/${realm}/roles/${roleId}/permissions`, { method: "PUT", body: { permissions } });

describe("role permissions (admin API)", () => {
  it("sets, replaces and reads a role's permissions, sorted and without duplicates", async () => {
    const { env, hr } = await setup();
    const put = await setPerms(env, "acme", hr, [READ, "b:write", READ]);
    expect(put.status).toBe(200);
    expect(await json(put)).toEqual({ permissions: ["b:write", READ] });
    await setPerms(env, "acme", hr, ["only:this"]);
    expect(await json(await api(env, `/api/realms/acme/roles/${hr}/permissions`))).toEqual({
      permissions: ["only:this"],
    });
    await setPerms(env, "acme", hr, []);
    expect(await json(await api(env, `/api/realms/acme/roles/${hr}/permissions`))).toEqual({ permissions: [] });
  });

  it("accepts * alone as a grant of everything, and still rejects a stray asterisk start", async () => {
    const { env, hr, readerToken, resolve } = await setup();
    expect((await setPerms(env, "acme", hr, ["*"])).status).toBe(200);
    expect(await json(await resolve("acme", await readerToken(), { roles: ["hr"] }))).toMatchObject({
      permissions: ["*"],
    });
    expect((await setPerms(env, "acme", hr, ["*x"])).status).toBe(422);
  });

  it("validates permissions and keeps roles per realm", async () => {
    const { env, hr, betaHr } = await setup();
    for (const permissions of [["UPPER"], [""], ["has space"], Array.from({ length: 201 }, (_, i) => `p:${i}`)])
      expect((await setPerms(env, "acme", hr, permissions)).status).toBe(422);
    expect((await setPerms(env, "acme", crypto.randomUUID(), ["a:b"])).status).toBe(404);
    // A role of realm beta cannot be reached through realm acme.
    expect((await setPerms(env, "acme", betaHr, ["a:b"])).status).toBe(404);
    expect((await api(env, `/api/realms/acme/roles/${betaHr}/permissions`)).status).toBe(404);
  });

  it("drops a role's permissions when the role is deleted", async () => {
    const { env, ops, readerToken, resolve } = await setup();
    await setPerms(env, "acme", ops, ["x:y"]);
    expect((await api(env, `/api/realms/acme/roles/${ops}`, { method: "DELETE" })).status).toBe(204);
    expect(await json(await resolve("acme", await readerToken(), { roles: ["ops"] }))).toMatchObject({
      permissions: [],
    });
  });
});

describe("POST /realms/{realm}/permissions/resolve", () => {
  it("returns the union of the named roles' permissions; unknown roles add nothing", async () => {
    const { env, hr, ops, readerToken, resolve } = await setup();
    await setPerms(env, "acme", hr, [READ, "shared:x"]);
    await setPerms(env, "acme", ops, ["shared:x", "b:write"]);
    const res = await resolve("acme", await readerToken(), { roles: ["ops", "hr", "ghost", "hr"] });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({
      roles: ["ghost", "hr", "ops"],
      permissions: ["b:write", READ, "shared:x"].sort(),
    });
    expect(await json(await resolve("acme", await readerToken(), { roles: [] }))).toMatchObject({ permissions: [] });
  });

  it("never mixes realms: another realm's role of the same name contributes nothing", async () => {
    const { env, betaHr, readerToken, resolve } = await setup();
    await setPerms(env, "beta", betaHr, ["beta:secret"]);
    const res = await resolve("acme", await readerToken(), { roles: ["hr"] });
    expect(JSON.stringify(await json(res))).not.toContain("beta:secret");
    // And a token of realm acme is not accepted by realm beta at all.
    expect((await resolve("beta", await readerToken(), { roles: ["hr"] })).status).toBe(401);
  });

  it("needs a service token with the permissions:read scope, and a client that may still use it", async () => {
    const { env, inviter, token, readerToken, resolve } = await setup();
    expect((await resolve("acme", null, { roles: ["hr"] })).status).toBe(401);
    expect((await resolve("acme", "not-a-token", { roles: ["hr"] })).status).toBe(401);
    // A client not allowed the scope cannot even get a token for it.
    expect((await token("acme", "inviter", inviter.secret, "permissions:read")).status).toBe(400);
    // A valid service token without the scope is refused.
    const inviteToken = (
      await json<{ access_token: string }>(await token("acme", "inviter", inviter.secret, "users:invite"))
    ).access_token;
    expect((await resolve("acme", inviteToken, { roles: ["hr"] })).status).toBe(401);
    // Taking the scope away stops a token already issued.
    const good = await readerToken();
    expect((await resolve("acme", good, { roles: ["hr"] })).status).toBe(200);
    await env.DB.prepare("UPDATE clients SET service_scopes = '[]' WHERE client_id = 'lib-reader'").run();
    expect((await resolve("acme", good, { roles: ["hr"] })).status).toBe(401);
  });

  describe("for one user", () => {
    const person = async (env: Env, realm: string, email: string, status = "active") =>
      (
        await json<{ id: string }>(
          await api(env, `/api/realms/${realm}/users`, { method: "POST", body: { email, displayName: email, status } }),
        )
      ).id;

    it("returns the person's current roles and their permissions", async () => {
      const { env, hr, ops, readerToken, resolve } = await setup();
      await setPerms(env, "acme", hr, [READ]);
      await setPerms(env, "acme", ops, ["b:write"]);
      const ana = await person(env, "acme", "ana@example.com");
      await api(env, `/api/realms/acme/users/${ana}/roles/${hr}`, { method: "PUT" });
      await api(env, `/api/realms/acme/users/${ana}/roles/${ops}`, { method: "PUT" });
      const res = await resolve("acme", await readerToken(), { user: ana });
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({ user: ana, roles: ["hr", "ops"], permissions: ["b:write", READ].sort() });
      // A role taken away is gone on the next call: nothing waits for a token to be reissued.
      await api(env, `/api/realms/acme/users/${ana}/roles/${hr}`, { method: "DELETE" });
      expect(await json(await resolve("acme", await readerToken(), { user: ana }))).toMatchObject({
        roles: ["ops"],
        permissions: ["b:write"],
      });
    });

    it("answers 404 for someone unknown, not active, or of another realm, all alike", async () => {
      const { env, readerToken, resolve } = await setup();
      const bearer = await readerToken();
      const invited = await person(env, "acme", "inv@example.com", "invited");
      const disabled = await person(env, "acme", "off@example.com", "disabled");
      const elsewhere = await person(env, "beta", "beta@example.com");
      for (const user of [crypto.randomUUID(), invited, disabled, elsewhere]) {
        const res = await resolve("acme", bearer, { user });
        expect(res.status).toBe(404);
        expect(await json(res)).toEqual({
          error: "not_found",
          error_description: "No active user with that id in this realm.",
        });
      }
    });

    it("is guarded like the roles form", async () => {
      const { env, resolve } = await setup();
      const ana = await person(env, "acme", "ana@example.com");
      expect((await resolve("acme", null, { user: ana })).status).toBe(401);
    });
  });

  it("validates the body", async () => {
    const { readerToken, resolve } = await setup();
    const bearer = await readerToken();
    for (const body of [
      {},
      { roles: "hr" },
      { roles: ["Bad Name"] },
      { roles: Array.from({ length: 51 }, (_, i) => `r${i}`) },
      { user: "" },
      { user: 42 },
      { user: "x".repeat(129) },
      { user: "a", roles: ["hr"] },
    ])
      expect((await resolve("acme", bearer, body)).status).toBe(400);
  });
});

describe("tokens carry role names only", () => {
  it("a service token has roles but never permissions", async () => {
    const { env, hr, reader, token } = await setup();
    await setPerms(env, "acme", hr, [READ]);
    await api(env, `/api/realms/acme/clients/${reader.client.id}/service-roles`, {
      method: "PUT",
      body: { roleIds: [hr] },
    });
    const claims = claimsOf(
      (await json<{ access_token: string }>(await token("acme", "lib-reader", reader.secret, "permissions:read")))
        .access_token,
    );
    expect(claims.roles).toEqual(["hr"]);
    expect(claims).not.toHaveProperty("permissions");
  });
});
