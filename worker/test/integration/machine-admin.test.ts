import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const FORM = "application/x-www-form-urlencoded";
const basic = (id: string, secret: string) => `Basic ${btoa(`${id}:${secret}`)}`;
const json = async <T = Record<string, any>>(res: Response) => (await res.json()) as T;

const human = async (env: Env, path: string, init: { method?: string; body?: unknown } = {}) =>
  app.request(
    path,
    {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(await adminHeaders(env)) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    },
    env,
  );
// Same origin as the token request: a token is only good for the issuer that minted it.
const machine = (env: Env, bearer: string | null, path: string, init: { method?: string; body?: unknown } = {}) =>
  app.request(
    `${ORIGIN}${path}`,
    {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    },
    env,
  );
const tokenFor = async (env: Env, realm: string, id: string, secret: string, scope: string) =>
  app.request(
    `${ORIGIN}/realms/${realm}/oauth/token`,
    {
      method: "POST",
      headers: { "content-type": FORM, authorization: basic(id, secret) },
      body: new URLSearchParams({ grant_type: "client_credentials", scope }),
    },
    env,
  );

/** Realm acme with a human-facing app and an inviter service client, and a CI client in master holding admin:service-clients. */
async function setup() {
  const env = testEnv();
  await human(env, "/api/realms", { method: "POST", body: { name: "acme", displayName: "Acme" } });
  const app1 = await json<{ client: { id: string } }>(
    await human(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "web", name: "Web", redirectUris: ["https://app.acme.co/cb"] },
    }),
  );
  const inviter = await json<{ client: { id: string }; secret: string }>(
    await human(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "inviter", name: "Inviter", grantTypes: ["client_credentials"] },
    }),
  );
  await human(env, `/api/realms/acme/clients/${inviter.client.id}/service-scopes`, {
    method: "PUT",
    body: { scopes: ["users:invite"] },
  });
  const ci = await json<{ client: { id: string }; secret: string }>(
    await human(env, "/api/realms/master/clients", {
      method: "POST",
      body: { clientId: "ci-provisioner", name: "CI", grantTypes: ["client_credentials"] },
    }),
  );
  const allow = await human(env, `/api/realms/master/clients/${ci.client.id}/service-scopes`, {
    method: "PUT",
    body: { scopes: ["admin:service-clients"] },
  });
  expect(allow.status).toBe(200);
  const ciToken = async () =>
    (
      await json<{ access_token: string }>(
        await tokenFor(env, "master", "ci-provisioner", ci.secret, "admin:service-clients"),
      )
    ).access_token;
  return { env, webRef: app1.client.id, inviter, ci, ciToken };
}

describe("service scopes (administrator)", () => {
  it("allows only the admin scope in master and only service scopes elsewhere", async () => {
    const { env, ci, inviter } = await setup();
    const put = (realm: string, id: string, scopes: string[]) =>
      human(env, `/api/realms/${realm}/clients/${id}/service-scopes`, { method: "PUT", body: { scopes } });
    expect((await put("master", ci.client.id, ["users:invite"])).status).toBe(422);
    expect((await put("acme", inviter.client.id, ["admin:service-clients"])).status).toBe(422);
    expect((await put("acme", inviter.client.id, ["users:invite", "permissions:read"])).status).toBe(200);
    expect(await json(await human(env, `/api/realms/acme/clients/${inviter.client.id}/service-scopes`))).toEqual({
      scopes: ["users:invite", "permissions:read"],
    });
  });

  it("refuses scopes for a client that does not use client_credentials", async () => {
    const { env, webRef } = await setup();
    const res = await human(env, `/api/realms/acme/clients/${webRef}/service-scopes`, {
      method: "PUT",
      body: { scopes: ["users:invite"] },
    });
    expect(res.status).toBe(422);
  });

  it("a master client cannot get a token for a scope no administrator allowed, nor a service scope", async () => {
    const { env, ci } = await setup();
    expect((await tokenFor(env, "master", "ci-provisioner", ci.secret, "users:invite")).status).toBe(400);
    expect((await tokenFor(env, "master", "ci-provisioner", ci.secret, "openid")).status).toBe(400);
  });
});

describe("a machine admin (master client holding admin:service-clients)", () => {
  it("creates a service client in another realm, allows permissions:read, and the new client works end to end", async () => {
    const { env, ciToken } = await setup();
    const bearer = await ciToken();
    const created = await machine(env, bearer, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "inspections-service", name: "Inspections (service)", grantTypes: ["client_credentials"] },
    });
    expect(created.status).toBe(201);
    const { client, secret } = await json<{ client: { id: string }; secret: string }>(created);
    expect(secret).toMatch(/^afs_/);

    const scopes = await machine(env, bearer, `/api/realms/acme/clients/${client.id}/service-scopes`, {
      method: "PUT",
      body: { scopes: ["permissions:read"] },
    });
    expect(scopes.status).toBe(200);

    const svc = await json<{ access_token: string }>(
      await tokenFor(env, "acme", "inspections-service", secret, "permissions:read"),
    );
    const resolve = await app.request(
      `${ORIGIN}/realms/acme/permissions/resolve`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${svc.access_token}` },
        body: JSON.stringify({ roles: ["hr"] }),
      },
      env,
    );
    expect(resolve.status).toBe(200);
  });

  it("can find and rotate a service client, and the old secret stops working", async () => {
    const { env, ciToken } = await setup();
    const bearer = await ciToken();
    const { client, secret } = await json<{ client: { id: string }; secret: string }>(
      await machine(env, bearer, "/api/realms/acme/clients", {
        method: "POST",
        body: { clientId: "ticketing-service", name: "Ticketing", grantTypes: ["client_credentials"] },
      }),
    );
    await machine(env, bearer, `/api/realms/acme/clients/${client.id}/service-scopes`, {
      method: "PUT",
      body: { scopes: ["permissions:read"] },
    });
    const listed = await json<{ clients: { clientId: string }[] }>(
      await machine(env, bearer, "/api/realms/acme/clients?search=ticketing-service"),
    );
    expect(listed.clients.map((item) => item.clientId)).toEqual(["ticketing-service"]);

    const rotated = await machine(env, bearer, `/api/realms/acme/clients/${client.id}/rotate-secret`, {
      method: "POST",
    });
    expect(rotated.status).toBe(200);
    const next = await json<{ secret: string }>(rotated);
    expect(next.secret).not.toBe(secret);
    expect((await tokenFor(env, "acme", "ticketing-service", secret, "permissions:read")).status).toBe(401);
    expect((await tokenFor(env, "acme", "ticketing-service", next.secret, "permissions:read")).status).toBe(200);
  });

  it("cannot touch anything but service clients: no apps people sign in to, no users, roles, realms, or itself", async () => {
    const { env, ciToken, webRef, inviter } = await setup();
    const bearer = await ciToken();
    const refused = async (res: Response) => expect([401, 403]).toContain(res.status);
    // A human-facing app: not created, not rotated, not edited, not given scopes.
    await refused(
      await machine(env, bearer, "/api/realms/acme/clients", {
        method: "POST",
        body: { clientId: "evil", name: "Evil", redirectUris: ["https://evil.test/cb"] },
      }),
    );
    await refused(
      await machine(env, bearer, "/api/realms/acme/clients", {
        method: "POST",
        body: {
          clientId: "mixed",
          name: "Mixed",
          grantTypes: ["client_credentials", "authorization_code"],
          redirectUris: ["https://x.test/cb"],
        },
      }),
    );
    await refused(await machine(env, bearer, `/api/realms/acme/clients/${webRef}/rotate-secret`, { method: "POST" }));
    await refused(
      await machine(env, bearer, `/api/realms/acme/clients/${webRef}`, { method: "PATCH", body: { name: "x" } }),
    );
    await refused(await machine(env, bearer, `/api/realms/acme/clients/${webRef}`, { method: "DELETE" }));
    await refused(
      await machine(env, bearer, `/api/realms/acme/clients/${webRef}/service-scopes`, {
        method: "PUT",
        body: { scopes: ["permissions:read"] },
      }),
    );
    // A service client an administrator gave users:invite: untouched, and the grantable list is fixed.
    await refused(
      await machine(env, bearer, `/api/realms/acme/clients/${inviter.client.id}/rotate-secret`, { method: "POST" }),
    );
    await refused(
      await machine(env, bearer, `/api/realms/acme/clients/${inviter.client.id}/service-scopes`, {
        method: "PUT",
        body: { scopes: [] },
      }),
    );
    // A service client an administrator gave a role is off limits too: rotating would hand CI that identity.
    const role = await json<{ id: string }>(
      await human(env, "/api/realms/acme/roles", { method: "POST", body: { name: "reader" } }),
    );
    const roled = await json<{ client: { id: string } }>(
      await human(env, "/api/realms/acme/clients", {
        method: "POST",
        body: { clientId: "roled-service", name: "Roled", grantTypes: ["client_credentials"] },
      }),
    );
    await human(env, `/api/realms/acme/clients/${roled.client.id}/service-scopes`, {
      method: "PUT",
      body: { scopes: ["permissions:read"] },
    });
    await human(env, `/api/realms/acme/clients/${roled.client.id}/service-roles`, {
      method: "PUT",
      body: { roleIds: [role.id] },
    });
    await refused(
      await machine(env, bearer, `/api/realms/acme/clients/${roled.client.id}/rotate-secret`, { method: "POST" }),
    );
    // Nothing else in the admin API.
    for (const [method, path] of [
      ["GET", "/api/me"],
      ["GET", "/api/realms"],
      ["GET", "/api/realms/acme/users"],
      ["GET", "/api/realms/acme/roles"],
      ["GET", "/api/realms/acme/events"],
      ["DELETE", "/api/realms/acme"],
      ["POST", "/api/realms"],
    ] as const)
      await refused(await machine(env, bearer, path, { method, body: method === "POST" ? { name: "x" } : undefined }));
    // The inviter still has what the administrator gave it.
    expect(await json(await human(env, `/api/realms/acme/clients/${inviter.client.id}/service-scopes`))).toEqual({
      scopes: ["users:invite"],
    });
  });

  it("cannot read the service accounts overview, which shows roles", async () => {
    const { env, ciToken } = await setup();
    expect((await machine(env, await ciToken(), "/api/realms/acme/service-accounts")).status).toBe(401);
  });

  it("cannot grant anything but permissions:read, and never in or to the master realm", async () => {
    const { env, ciToken, ci } = await setup();
    const bearer = await ciToken();
    const { client } = await json<{ client: { id: string } }>(
      await machine(env, bearer, "/api/realms/acme/clients", {
        method: "POST",
        body: { clientId: "x-service", name: "X", grantTypes: ["client_credentials"] },
      }),
    );
    for (const scope of ["users:invite", "users:reset_password", "admin:service-clients"])
      expect(
        (
          await machine(env, bearer, `/api/realms/acme/clients/${client.id}/service-scopes`, {
            method: "PUT",
            body: { scopes: [scope] },
          })
        ).status,
      ).toBe(403);
    // Master: it cannot list or change its own client, or create anything there.
    for (const [method, path, body] of [
      ["GET", "/api/realms/master/clients", undefined],
      ["POST", "/api/realms/master/clients", { clientId: "backdoor", name: "B", grantTypes: ["client_credentials"] }],
      ["PUT", `/api/realms/master/clients/${ci.client.id}/service-scopes`, { scopes: ["admin:service-clients"] }],
      ["POST", `/api/realms/master/clients/${ci.client.id}/rotate-secret`, undefined],
    ] as const)
      expect([401, 403]).toContain((await machine(env, bearer, path, { method, body })).status);
  });

  it("stops at once when the client is disabled or loses the scope, and rejects other tokens", async () => {
    const { env, ciToken, ci, inviter } = await setup();
    const bearer = await ciToken();
    expect((await machine(env, bearer, "/api/realms/acme/clients")).status).toBe(200);

    // A service token from a normal realm is not an admin credential.
    const inviterToken = (
      await json<{ access_token: string }>(await tokenFor(env, "acme", "inviter", inviter.secret, "users:invite"))
    ).access_token;
    expect((await machine(env, inviterToken, "/api/realms/acme/clients")).status).toBe(401);
    expect((await machine(env, null, "/api/realms/acme/clients")).status).toBe(401);
    expect((await machine(env, "not.a.token", "/api/realms/acme/clients")).status).toBe(401);

    await env.DB.prepare("UPDATE clients SET service_scopes = '[]' WHERE id = ?").bind(ci.client.id).run();
    expect((await machine(env, bearer, "/api/realms/acme/clients")).status).toBe(401);
    await env.DB.prepare(
      "UPDATE clients SET service_scopes = '[\"admin:service-clients\"]', status = 'disabled' WHERE id = ?",
    )
      .bind(ci.client.id)
      .run();
    expect((await machine(env, bearer, "/api/realms/acme/clients")).status).toBe(401);
  });

  it("is recorded in the audit log as the client, not as a person", async () => {
    const { env, ciToken } = await setup();
    const bearer = await ciToken();
    await machine(env, bearer, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "audited-service", name: "A", grantTypes: ["client_credentials"] },
    });
    const events = await json<{ events: { actorEmail: string | null; type: string }[] }>(
      await human(env, "/api/realms/acme/events?category=admin&limit=50"),
    );
    expect(events.events.some((event) => event.actorEmail === "client:ci-provisioner")).toBe(true);
  });
});
