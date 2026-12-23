import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const create = async (env: Env, body: object) =>
  app.request(
    "/api/realms",
    {
      method: "POST",
      headers: { "content-type": "application/json", ...(await adminHeaders(env)) },
      body: JSON.stringify(body),
    },
    env,
  );
const discover = (env: Env, realm: string, origin = ORIGIN) =>
  app.request(`${origin}/realms/${realm}/.well-known/openid-configuration`, {}, env);

describe("GET /realms/{realm}/.well-known/openid-configuration", () => {
  it("names the realm as the issuer and puts every endpoint under it", async () => {
    const env = testEnv();
    await create(env, { name: "acme-sandbox", displayName: "Sandbox" });
    const res = await discover(env, "acme-sandbox");
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Record<string, any>;
    const base = `${ORIGIN}/realms/acme-sandbox`;
    expect(doc.issuer).toBe(base);
    expect(doc.authorization_endpoint).toBe(`${base}/oauth/authorize`);
    for (const key of [
      "token_endpoint",
      "userinfo_endpoint",
      "jwks_uri",
      "revocation_endpoint",
      "introspection_endpoint",
    ])
      expect(doc[key]).toMatch(new RegExp(`^${base}/oauth/`));
    expect(doc.code_challenge_methods_supported).toEqual(["S256"]);
    expect(doc.grant_types_supported).toEqual(["authorization_code", "refresh_token", "client_credentials"]);
    expect(doc.request_parameter_supported).toBe(true);
    expect(doc.request_uri_parameter_supported).toBe(false);
    expect(doc.scopes_supported).toEqual(["openid", "profile", "email", "address", "phone", "offline_access"]);
  });

  it("follows the address the request came in on, so each deployment host gets its own issuer", async () => {
    const env = testEnv();
    await create(env, { name: "acme", displayName: "Acme" });
    expect(((await (await discover(env, "acme", "https://auth.acme.co")).json()) as any).issuer).toBe(
      "https://auth.acme.co/realms/acme",
    );
  });

  it("gives two realms two different issuers", async () => {
    const env = testEnv();
    await create(env, { name: "one", displayName: "One" });
    await create(env, { name: "two", displayName: "Two" });
    const [a, b] = await Promise.all([discover(env, "one"), discover(env, "two")]);
    expect(((await a.json()) as any).issuer).not.toBe(((await b.json()) as any).issuer);
  });

  it("is public metadata: readable cross-origin and briefly cacheable", async () => {
    const env = testEnv();
    await create(env, { name: "acme", displayName: "Acme" });
    const res = await discover(env, "acme");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
  });

  it("is a JSON 404 for an unknown realm, never the single-page app", async () => {
    const res = await discover(testEnv(), "nope-realm");
    expect(res.status).toBe(404);
    expect(((await res.json()) as any).error.code).toBe("realm_not_found");
  });

  it("is a 404 for a disabled realm", async () => {
    const env = testEnv();
    await create(env, { name: "acme", displayName: "Acme", status: "disabled" });
    const res = await discover(env, "acme");
    expect(res.status).toBe(404);
    expect(((await res.json()) as any).error.code).toBe("realm_unavailable");
  });

  it("no longer serves a global document with endpoints that do not exist", async () => {
    const res = await app.request(`${ORIGIN}/.well-known/openid-configuration`, {}, testEnv());
    expect(res.headers.get("content-type")).not.toContain("json");
  });
});
