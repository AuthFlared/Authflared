import { beforeEach, describe, expect, it } from "vitest";
import app from "../../src/index";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

// The admin token from support/admin is issued for this origin.
const ORIGIN = "http://localhost";

const api = async (env: Env, path: string, init: { method?: string; body?: unknown } = {}) =>
  app.request(
    `${ORIGIN}${path}`,
    {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(await adminHeaders(env)) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    },
    env,
  );
const discover = (env: Env, email: unknown, headers: Record<string, string> = {}) =>
  app.request(
    `${ORIGIN}/discover`,
    {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ email }),
    },
    env,
  );
const json = async <T = Record<string, any>>(res: Response) => (await res.json()) as T;

let env: Env;
beforeEach(async () => {
  env = testEnv();
  await api(env, "/api/realms", { method: "POST", body: { name: "acme", displayName: "Acme Corp" } });
  await api(env, "/api/realms", { method: "POST", body: { name: "globex", displayName: "Globex" } });
});

describe("realm domains (admin)", () => {
  it("adds, lists and removes a domain", async () => {
    const created = await api(env, "/api/realms/acme/domains", { method: "POST", body: { domain: " Acme.Example " } });
    expect(created.status).toBe(201);
    const domain = await json(created);
    expect(domain.domain).toBe("acme.example");

    const listed = await json(await api(env, "/api/realms/acme/domains"));
    expect(listed.total).toBe(1);
    expect(listed.domains[0].id).toBe(domain.id);

    expect((await api(env, `/api/realms/acme/domains/${domain.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await json(await api(env, "/api/realms/acme/domains"))).total).toBe(0);
  });

  it("gives a domain to one realm only", async () => {
    await api(env, "/api/realms/acme/domains", { method: "POST", body: { domain: "acme.example" } });
    const again = await api(env, "/api/realms/globex/domains", { method: "POST", body: { domain: "acme.example" } });
    expect(again.status).toBe(409);
    expect((await json(again)).error.code).toBe("realm_domain_taken");
    const twice = await api(env, "/api/realms/acme/domains", { method: "POST", body: { domain: "acme.example" } });
    expect(twice.status).toBe(409);
  });

  it.each([
    "localhost",
    "*.acme.example",
    "acme.example.",
    "10.0.0.1",
    "acme_example.com",
    "-acme.example",
    "a@b.example",
  ])("refuses %s", async (domain) => {
    const res = await api(env, "/api/realms/acme/domains", { method: "POST", body: { domain } });
    expect(res.status).toBe(422);
  });

  it("never gives the master realm a domain", async () => {
    const res = await api(env, "/api/realms/master/domains", { method: "POST", body: { domain: "admins.example" } });
    expect(res.status).toBe(409);
  });

  it("does not show or delete another realm's domains", async () => {
    const domain = await json(
      await api(env, "/api/realms/acme/domains", { method: "POST", body: { domain: "acme.example" } }),
    );
    expect((await json(await api(env, "/api/realms/globex/domains"))).total).toBe(0);
    expect((await api(env, `/api/realms/globex/domains/${domain.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await json(await api(env, "/api/realms/acme/domains"))).total).toBe(1);
  });

  it("needs an admin token", async () => {
    const res = await app.request(
      `${ORIGIN}/api/realms/acme/domains`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ domain: "x.example" }),
      },
      env,
    );
    expect(res.status).toBe(401);
  });
});

describe("POST /discover", () => {
  beforeEach(async () => {
    await api(env, "/api/realms/acme/domains", { method: "POST", body: { domain: "acme.example" } });
  });

  it("finds the realm from the email's domain", async () => {
    const res = await discover(env, "Mia.Person@ACME.example");
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await json(res)).toEqual({
      realm: "acme",
      displayName: "Acme Corp",
      issuer: `${ORIGIN}/realms/acme`,
      authorizationEndpoint: `${ORIGIN}/realms/acme/oauth/authorize`,
    });
  });

  it("does not match a subdomain or a look-alike domain", async () => {
    expect((await discover(env, "mia@eu.acme.example")).status).toBe(404);
    expect((await discover(env, "mia@notacme.example")).status).toBe(404);
  });

  it("answers 404 for an unknown domain or an address without one", async () => {
    const res = await discover(env, "someone@unknown.example");
    expect(res.status).toBe(404);
    expect((await json(res)).error.code).toBe("realm_not_found_for_email");
    expect((await discover(env, "no-at-sign.example")).status).toBe(404);
    expect((await discover(env, "@acme.example")).status).toBe(404);
  });

  it("does not offer a disabled realm", async () => {
    await api(env, "/api/realms/acme", { method: "PATCH", body: { status: "disabled" } });
    expect((await discover(env, "mia@acme.example")).status).toBe(404);
  });

  it("stops answering once the domain is removed", async () => {
    const { domains } = await json(await api(env, "/api/realms/acme/domains"));
    await api(env, `/api/realms/acme/domains/${domains[0].id}`, { method: "DELETE" });
    expect((await discover(env, "mia@acme.example")).status).toBe(404);
  });

  it("refuses a body without an email", async () => {
    expect((await discover(env, 42)).status).toBe(422);
  });

  it("is rate limited per client IP", async () => {
    const keys: string[] = [];
    const limited = testEnv({
      DB: env.DB,
      DISCOVERY_LIMITER: {
        limit: async ({ key }: { key: string }) => {
          keys.push(key);
          return { success: keys.length <= 1 };
        },
      },
    } as unknown as Partial<Env>);
    expect((await discover(limited, "mia@acme.example", { "cf-connecting-ip": "203.0.113.9" })).status).toBe(200);
    const res = await discover(limited, "mia@acme.example", { "cf-connecting-ip": "203.0.113.9" });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(keys).toEqual(["discover:203.0.113.9", "discover:203.0.113.9"]);
  });

  it("answers the CORS preflight", async () => {
    const res = await app.request(`${ORIGIN}/discover`, { method: "OPTIONS" }, env);
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-methods")).toBe("POST");
  });
});
