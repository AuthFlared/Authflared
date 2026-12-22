import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const api = async (env: Env, path: string, method = "GET", body?: unknown) => {
  const res = await app.request(
    path,
    {
      method,
      headers: { "content-type": "application/json", ...(await adminHeaders(env)) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};
const tokenFor = (env: Env, id: string, secret: string) =>
  app.request(
    "http://idp.test/realms/acme/oauth/token",
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: id,
        client_secret: secret,
        scope: "permissions:read",
      }),
    },
    env,
  );
const claimsOf = (jwt: string) => JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));

/** Realm acme with an application, an application that also acts as itself, and a machine with a scope and a role. */
async function setup() {
  const env = testEnv();
  await api(env, "/api/realms", "POST", { name: "acme", displayName: "Acme" });
  const create = async (body: object) => (await api(env, "/api/realms/acme/clients", "POST", body)).body;
  await create({ clientId: "web", name: "Web", redirectUris: ["https://app.acme.co/cb"] });
  await create({
    clientId: "reports",
    name: "Reports",
    redirectUris: ["https://reports.acme.co/cb"],
    grantTypes: ["authorization_code", "client_credentials"],
  });
  const billing = await create({ clientId: "billing", name: "Billing", grantTypes: ["client_credentials"] });
  const path = `/api/realms/acme/clients/${billing.client.id}`;
  await api(env, `${path}/service-scopes`, "PUT", { scopes: ["permissions:read"] });
  const role = (await api(env, "/api/realms/acme/roles", "POST", { name: "mailer" })).body;
  await api(env, `${path}/service-roles`, "PUT", { roleIds: [role.id] });
  return { env, billing, role };
}

describe("a service account is never mistaken for a person", () => {
  it("refuses a client ID that looks like a user ID", async () => {
    const { env } = await setup();
    const user = (await api(env, "/api/realms/acme/users", "POST", { email: "mia@acme.co" })).body;
    const res = await api(env, "/api/realms/acme/clients", "POST", {
      clientId: user.id,
      name: "Not Mia",
      grantTypes: ["client_credentials"],
    });
    expect(res.status).toBe(422);
    expect(res.body.error.issues[0].path).toBe("clientId");
  });

  it("gives no token to a client that got such an ID before the rule existed", async () => {
    const { env, billing } = await setup();
    expect((await tokenFor(env, "billing", billing.secret)).status).toBe(200);
    const id = crypto.randomUUID();
    await env.DB.prepare("UPDATE clients SET client_id = ? WHERE id = ?").bind(id, billing.client.id).run();
    const res = await tokenFor(env, id, billing.secret);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "unauthorized_client" });
  });

  it("labels its token as a service's", async () => {
    const { env, billing } = await setup();
    const { access_token } = (await (await tokenFor(env, "billing", billing.secret)).json()) as any;
    expect(claimsOf(access_token)).toMatchObject({ sub: "billing", client_id: "billing", subject_type: "service" });
  });
});

describe("GET /api/realms/{realm}/service-accounts", () => {
  it("lists only the machines, with their scopes and roles and never the secret", async () => {
    const { env, billing, role } = await setup();
    const { status, body } = await api(env, "/api/realms/acme/service-accounts");
    expect(status).toBe(200);
    expect(body).toMatchObject({
      total: 1,
      serviceAccounts: [
        {
          client: { id: billing.client.id, clientId: "billing" },
          scopes: ["permissions:read"],
          roles: [{ id: role.id, name: "mailer" }],
        },
      ],
    });
    expect(JSON.stringify(body)).not.toContain(billing.secret);
    expect(JSON.stringify(body)).not.toMatch(/secretHash|secret_hash/);
  });

  it("searches, and pages past the number of values one D1 statement may bind", async () => {
    const { env } = await setup();
    const realm = (await api(env, "/api/realms/acme")).body;
    await env.DB.batch(
      Array.from({ length: 120 }, (_, i) =>
        env.DB.prepare(
          "INSERT INTO clients (id, realm_id, client_id, name, grant_types) VALUES (?, ?, ?, ?, '[\"client_credentials\"]')",
        ).bind(crypto.randomUUID(), realm.id, `job-${i}`, `Job ${i}`),
      ),
    );
    const all = (await api(env, "/api/realms/acme/service-accounts?limit=200")).body;
    expect(all.serviceAccounts).toHaveLength(121);
    const found = (await api(env, "/api/realms/acme/service-accounts?search=bill")).body;
    expect(found.serviceAccounts.map((a: any) => a.client.clientId)).toEqual(["billing"]);
    expect(found.total).toBe(1);
  });

  it("keeps realms apart", async () => {
    const { env } = await setup();
    await api(env, "/api/realms", "POST", { name: "other", displayName: "Other" });
    expect((await api(env, "/api/realms/other/service-accounts")).body).toEqual({ serviceAccounts: [], total: 0 });
    expect((await api(env, "/api/realms/nope/service-accounts")).status).toBe(404);
  });

  it("needs an administrator", async () => {
    const { env } = await setup();
    expect((await app.request("/api/realms/acme/service-accounts", {}, env)).status).toBe(401);
  });

  it("splits the client list and counts by kind, and leaves them whole without one", async () => {
    const { env } = await setup();
    const ids = async (query: string) =>
      (await api(env, `/api/realms/acme/clients${query}`)).body.clients.map((c: any) => c.clientId).sort();
    expect(await ids("?kind=application")).toEqual(["reports", "web"]);
    expect(await ids("?kind=service")).toEqual(["billing"]);
    expect(await ids("")).toEqual(["billing", "reports", "web"]);
    const total = async (query: string) => (await api(env, `/api/realms/acme/clients/summary${query}`)).body.total;
    expect([await total("?kind=application"), await total("?kind=service"), await total("")]).toEqual([2, 1, 3]);
    expect((await api(env, "/api/realms/acme/clients?kind=robot")).status).toBe(422);
  });
});
