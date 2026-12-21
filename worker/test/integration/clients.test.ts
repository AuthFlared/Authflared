import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { sha256Hex } from "../../src/lib/secret";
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
const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;
const realm = (env: Env, name: string) =>
  call(env, "/api/realms", { method: "POST", body: { name, displayName: name } });
const create = (env: Env, realmName: string, body: unknown) =>
  call(env, `/api/realms/${realmName}/clients`, { method: "POST", body });
const web = { clientId: "acme-web", name: "Acme web", redirectUris: ["https://acme.co/callback"] };

type Created = { client: Record<string, unknown> & { id: string }; secret: string | null };

async function setup() {
  const env = testEnv();
  await realm(env, "realm-a");
  await realm(env, "realm-b");
  return env;
}

describe("clients API", () => {
  it("registers a confidential client with defaults and returns its secret once", async () => {
    const env = await setup();
    const res = await create(env, "realm-a", web);
    expect(res.status).toBe(201);
    const { client, secret } = await json<Created>(res);
    expect(client).toMatchObject({
      clientId: "acme-web",
      name: "Acme web",
      description: null,
      protocol: "oidc",
      type: "confidential",
      status: "enabled",
      redirectUris: ["https://acme.co/callback"],
      grantTypes: ["authorization_code", "refresh_token"],
      requirePkce: true,
      hasSecret: true,
    });
    expect(secret).toMatch(/^afs_[A-Za-z0-9_-]{43}$/);
    expect(client.secretLast4).toBe(secret!.slice(-4));
    expect(client.secretRotatedAt).toEqual(expect.any(String));
    expect(Object.keys(client)).not.toContain("secret");
    expect(Object.keys(client).join()).not.toMatch(/hash/i);
  });

  it("stores only a hash of the secret, and never returns the secret again", async () => {
    const env = await setup();
    const { client, secret } = await json<Created>(await create(env, "realm-a", web));
    const row = await env.DB.prepare("SELECT secret_hash FROM clients WHERE id = ?")
      .bind(client.id)
      .first<{ secret_hash: string }>();
    expect(row?.secret_hash).toBe(await sha256Hex(secret!));
    expect(row?.secret_hash).not.toContain(secret!.slice(4));

    const fetched = await (await call(env, `/api/realms/realm-a/clients/${client.id}`)).text();
    const listed = await (await call(env, "/api/realms/realm-a/clients")).text();
    for (const body of [fetched, listed]) {
      expect(body).not.toContain(secret!);
      expect(body).not.toContain(row!.secret_hash);
    }
  });

  it("registers a public client with no secret and PKCE required", async () => {
    const env = await setup();
    const { client, secret } = await json<Created>(
      await create(env, "realm-a", { ...web, clientId: "spa-app", type: "public" }),
    );
    expect(secret).toBeNull();
    expect(client).toMatchObject({ type: "public", hasSecret: false, secretLast4: null, requirePkce: true });
  });

  it("accepts a machine client that uses only client credentials and needs no redirect URI", async () => {
    const env = await setup();
    const res = await create(env, "realm-a", {
      clientId: "ci-service",
      name: "CI",
      grantTypes: ["client_credentials"],
    });
    expect(res.status).toBe(201);
    expect((await json<Created>(res)).client).toMatchObject({ redirectUris: [], grantTypes: ["client_credentials"] });
  });

  it.each([
    ["authorization code without a redirect URI", { clientId: "no-redirect", name: "x" }, "redirectUris"],
    [
      "refresh token without authorization code",
      { ...web, clientId: "refresh-only", grantTypes: ["refresh_token"] },
      "grantTypes",
    ],
    ["no grant types", { ...web, clientId: "no-grants", grantTypes: [] }, "grantTypes"],
    [
      "repeated grant types",
      { ...web, clientId: "dup-grants", grantTypes: ["authorization_code", "authorization_code"] },
      "grantTypes",
    ],
    [
      "repeated redirect URIs",
      { ...web, clientId: "dup-uris", redirectUris: ["https://a.co/cb", "https://a.co/cb"] },
      "redirectUris",
    ],
    [
      "public client with client credentials",
      { ...web, clientId: "pub-cc", type: "public", grantTypes: ["authorization_code", "client_credentials"] },
      "grantTypes",
    ],
    [
      "public client without PKCE",
      { ...web, clientId: "pub-nopkce", type: "public", requirePkce: false },
      "requirePkce",
    ],
  ])("rejects: %s", async (_label, body, path) => {
    const env = await setup();
    const res = await create(env, "realm-a", body);
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({
      error: { code: "validation_error", issues: expect.arrayContaining([expect.objectContaining({ path })]) },
    });
  });

  it.each([
    ["plain http", "http://example.com/cb"],
    ["a fragment", "https://acme.co/cb#x"],
    ["a wildcard", "https://*.acme.co/cb"],
    ["not a URL", "acme.co/cb"],
    ["a custom scheme", "javascript:alert(1)"],
  ])("rejects a redirect URI with %s", async (_label, uri) => {
    const env = await setup();
    expect((await create(env, "realm-a", { ...web, redirectUris: [uri] })).status).toBe(422);
  });

  it("allows http redirect URIs for localhost", async () => {
    const env = await setup();
    const res = await create(env, "realm-a", {
      ...web,
      redirectUris: ["http://localhost:3000/cb", "http://127.0.0.1:8080/cb"],
    });
    expect(res.status).toBe(201);
  });

  it.each([
    ["uppercase", { ...web, clientId: "Acme-Web" }],
    ["too short", { ...web, clientId: "ab" }],
    ["leading hyphen", { ...web, clientId: "-acme" }],
    ["trailing hyphen", { ...web, clientId: "acme-" }],
    ["spaces", { ...web, clientId: "acme web" }],
    ["blank name", { ...web, name: "  " }],
    ["unknown field", { ...web, owner: "me" }],
    ["realmId in the body", { ...web, realmId: "11111111-1111-4111-8111-111111111111" }],
    ["bad protocol", { ...web, protocol: "saml" }],
    ["bad type", { ...web, type: "semi" }],
  ])("rejects an invalid create: %s", async (_label, body) => {
    const env = await setup();
    expect((await create(env, "realm-a", body)).status).toBe(422);
  });

  it("rejects a duplicate client ID in a realm, and allows it in another", async () => {
    const env = await setup();
    await create(env, "realm-a", web);
    const dup = await create(env, "realm-a", web);
    expect(dup.status).toBe(409);
    expect(await json(dup)).toMatchObject({ error: { code: "client_exists" } });
    expect((await create(env, "realm-b", web)).status).toBe(201);
  });

  it("404s for an unknown realm on every client route", async () => {
    const env = testEnv();
    const id = "11111111-1111-4111-8111-111111111111";
    for (const [method, path, body] of [
      ["GET", "/api/realms/nope/clients"],
      ["POST", "/api/realms/nope/clients", web],
      ["GET", "/api/realms/nope/clients/summary"],
      ["GET", `/api/realms/nope/clients/${id}`],
      ["PATCH", `/api/realms/nope/clients/${id}`, { name: "x" }],
      ["POST", `/api/realms/nope/clients/${id}/rotate-secret`],
      ["DELETE", `/api/realms/nope/clients/${id}`],
    ] as const) {
      const res = await call(env, path, { method, body });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await json(res)).toMatchObject({ error: { code: "realm_not_found" } });
    }
  });

  it("lists newest first, filters, and pages", async () => {
    const env = await setup();
    await create(env, "realm-a", { ...web, clientId: "dashboard-web", name: "Dashboard" });
    await create(env, "realm-a", { ...web, clientId: "portal-spa", name: "Portal", type: "public" });
    await create(env, "realm-a", {
      clientId: "billing-api",
      name: "Billing",
      protocol: "oauth2",
      grantTypes: ["client_credentials"],
      status: "disabled",
    });
    const ids = async (query: string) =>
      (
        await json<{ clients: { clientId: string }[] }>(await call(env, `/api/realms/realm-a/clients?${query}`))
      ).clients.map((c) => c.clientId);
    expect(await ids("")).toHaveLength(3);
    expect(await ids("search=PORTAL")).toEqual(["portal-spa"]);
    expect(await ids("search=billing")).toEqual(["billing-api"]);
    expect(await ids("status=disabled")).toEqual(["billing-api"]);
    expect(await ids("protocol=oauth2")).toEqual(["billing-api"]);
    expect(await ids("protocol=oidc&status=enabled")).toHaveLength(2);
    const page = await json<{ clients: unknown[]; total: number }>(
      await call(env, "/api/realms/realm-a/clients?limit=2&offset=2"),
    );
    expect(page).toMatchObject({ total: 3 });
    expect(page.clients).toHaveLength(1);
    expect((await call(env, "/api/realms/realm-a/clients?limit=0")).status).toBe(422);
    expect((await call(env, `/api/realms/realm-a/clients?search=${"a".repeat(41)}`)).status).toBe(422);
  });

  it("summarises the realm's clients only", async () => {
    const env = await setup();
    await create(env, "realm-a", web);
    await create(env, "realm-a", { ...web, clientId: "spa-app", type: "public" });
    await create(env, "realm-a", {
      clientId: "api-svc",
      name: "API",
      protocol: "oauth2",
      grantTypes: ["client_credentials"],
      status: "disabled",
    });
    await create(env, "realm-b", web);
    expect(await json(await call(env, "/api/realms/realm-a/clients/summary"))).toEqual({
      total: 3,
      enabled: 2,
      disabled: 1,
      oidc: 2,
      confidential: 2,
    });
    expect(await json(await call(env, "/api/realms/realm-b/clients/summary"))).toEqual({
      total: 1,
      enabled: 1,
      disabled: 0,
      oidc: 1,
      confidential: 1,
    });
  });

  it("updates only what is sent, and keeps the secret", async () => {
    const env = await setup();
    const { client, secret } = await json<Created>(await create(env, "realm-a", web));
    const res = await call(env, `/api/realms/realm-a/clients/${client.id}`, {
      method: "PATCH",
      body: {
        name: "Renamed",
        description: "Main app",
        redirectUris: ["https://acme.co/cb", "https://acme.co/cb2"],
        status: "disabled",
      },
    });
    expect(await json(res)).toMatchObject({
      name: "Renamed",
      description: "Main app",
      status: "disabled",
      clientId: "acme-web",
      hasSecret: true,
      secretLast4: secret!.slice(-4),
      redirectUris: ["https://acme.co/cb", "https://acme.co/cb2"],
    });
    expect(
      await json(
        await call(env, `/api/realms/realm-a/clients/${client.id}`, { method: "PATCH", body: { description: null } }),
      ),
    ).toMatchObject({ description: null });
  });

  it("checks the rules against the whole client when patching", async () => {
    const env = await setup();
    const confidential = (await json<Created>(await create(env, "realm-a", web))).client;
    const publicOne = (
      await json<Created>(await create(env, "realm-a", { ...web, clientId: "spa-app", type: "public" }))
    ).client;
    const patch = (id: string, body: unknown) =>
      call(env, `/api/realms/realm-a/clients/${id}`, { method: "PATCH", body });
    expect((await patch(confidential.id, { redirectUris: [] })).status).toBe(422);
    expect((await patch(confidential.id, { grantTypes: ["refresh_token"] })).status).toBe(422);
    expect((await patch(publicOne.id, { grantTypes: ["authorization_code", "client_credentials"] })).status).toBe(422);
    expect((await patch(publicOne.id, { requirePkce: false })).status).toBe(422);
    expect((await patch(confidential.id, { grantTypes: ["client_credentials"], redirectUris: [] })).status).toBe(200);
    expect((await patch(confidential.id, { requirePkce: false })).status).toBe(200);
  });

  it("cannot change the client ID, protocol, type, or realm", async () => {
    const env = await setup();
    const { client } = await json<Created>(await create(env, "realm-a", web));
    for (const body of [
      { clientId: "other" },
      { protocol: "oauth2" },
      { type: "public" },
      { realmId: "11111111-1111-4111-8111-111111111111" },
      { secretHash: "x" },
    ]) {
      expect(
        (await call(env, `/api/realms/realm-a/clients/${client.id}`, { method: "PATCH", body })).status,
        JSON.stringify(body),
      ).toBe(422);
    }
  });

  it("rotates the secret: new value, old hash gone, response shows it once", async () => {
    const env = await setup();
    const { client, secret: first } = await json<Created>(await create(env, "realm-a", web));
    const res = await call(env, `/api/realms/realm-a/clients/${client.id}/rotate-secret`, { method: "POST" });
    expect(res.status).toBe(200);
    const { client: rotated, secret: second } = await json<Created>(res);
    expect(second).toMatch(/^afs_/);
    expect(second).not.toBe(first);
    expect(rotated.secretLast4).toBe(second!.slice(-4));
    const row = await env.DB.prepare("SELECT secret_hash FROM clients WHERE id = ?")
      .bind(client.id)
      .first<{ secret_hash: string }>();
    expect(row?.secret_hash).toBe(await sha256Hex(second!));
    expect(row?.secret_hash).not.toBe(await sha256Hex(first!));
  });

  it("cannot rotate the secret of a public client", async () => {
    const env = await setup();
    const { client } = await json<Created>(
      await create(env, "realm-a", { ...web, clientId: "spa-app", type: "public" }),
    );
    const res = await call(env, `/api/realms/realm-a/clients/${client.id}/rotate-secret`, { method: "POST" });
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({ error: { issues: [{ path: "type" }] } });
  });

  it("deletes a client, then 404s", async () => {
    const env = await setup();
    const { client } = await json<Created>(await create(env, "realm-a", web));
    expect((await call(env, `/api/realms/realm-a/clients/${client.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await call(env, `/api/realms/realm-a/clients/${client.id}`)).status).toBe(404);
    expect((await call(env, `/api/realms/realm-a/clients/${client.id}`, { method: "DELETE" })).status).toBe(404);
  });

  describe("realm isolation", () => {
    it("never returns, changes, rotates, or deletes another realm's client", async () => {
      const env = await setup();
      const { client, secret } = await json<Created>(await create(env, "realm-a", web));
      const other = `/api/realms/realm-b/clients/${client.id}`;
      expect((await call(env, other)).status).toBe(404);
      expect((await call(env, other, { method: "PATCH", body: { name: "Hijacked", status: "disabled" } })).status).toBe(
        404,
      );
      expect((await call(env, `${other}/rotate-secret`, { method: "POST" })).status).toBe(404);
      expect((await call(env, other, { method: "DELETE" })).status).toBe(404);

      expect(await json(await call(env, `/api/realms/realm-a/clients/${client.id}`))).toMatchObject({
        name: "Acme web",
        status: "enabled",
        secretLast4: secret!.slice(-4),
      });
      expect((await json<{ total: number }>(await call(env, "/api/realms/realm-b/clients"))).total).toBe(0);
    });

    it("deletes a realm's clients with the realm and leaves other realms alone", async () => {
      const env = await setup();
      await create(env, "realm-a", web);
      await create(env, "realm-b", { ...web, clientId: "b-app" });
      expect((await call(env, "/api/realms/realm-a", { method: "DELETE" })).status).toBe(204);
      const { results } = await env.DB.prepare("SELECT client_id FROM clients WHERE client_id <> 'admin-console'").all<{
        client_id: string;
      }>();
      expect(results.map((row) => row.client_id)).toEqual(["b-app"]);
    });
  });
});
