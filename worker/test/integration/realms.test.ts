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

const create = (env: Env, body: unknown) => call(env, "/api/realms", { method: "POST", body });

describe("realms API", () => {
  it("starts with only the master realm", async () => {
    const res = await call(testEnv(), "/api/realms");
    expect(res.status).toBe(200);
    const { realms } = (await res.json()) as { realms: { name: string }[] };
    expect(realms.map((realm) => realm.name)).toEqual(["master"]);
  });

  it("creates a realm with the database defaults", async () => {
    const env = testEnv();
    const res = await create(env, { name: "acme-production", displayName: "Production realm" });
    expect(res.status).toBe(201);
    const realm = (await res.json()) as Record<string, unknown>;
    expect(realm).toMatchObject({
      name: "acme-production",
      displayName: "Production realm",
      status: "active",
      requireMfa: false,
      passwordMinLength: 12,
      loginMethods: ["password"],
      sessionIdleTimeout: 1800,
      sessionMaxLifetime: 28800,
      accessTokenTtl: 900,
      refreshTokenRotation: true,
      logoUrl: null,
      accentColor: null,
    });
    expect(realm.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Date(realm.createdAt as string).toISOString()).toBe(realm.createdAt);
  });

  it("creates a realm with explicit settings", async () => {
    const env = testEnv();
    const res = await create(env, {
      name: "acme-staging",
      displayName: "Staging",
      requireMfa: true,
      accentColor: "#1A2b3C",
      loginMethods: ["password", "email_otp"],
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      requireMfa: true,
      accentColor: "#1A2b3C",
      loginMethods: ["password", "email_otp"],
    });
  });

  it("refuses settings that would do nothing, instead of accepting them silently", async () => {
    const env = testEnv();
    await create(env, { name: "acme", displayName: "Acme" });
    for (const body of [
      { allowedEmailDomains: ["acme.co"] },
      { allowRegistration: true },
      { emailProvider: "resend" },
      { emailFrom: "noreply@acme.co" },
      { emailSettings: { key: "x" } },
      { settings: { a: 1 } },
      { loginMethods: ["password", "passkey"] },
      { loginMethods: ["social"] },
    ])
      expect((await call(env, "/api/realms/acme", { method: "PATCH", body })).status, JSON.stringify(body)).toBe(422);
  });

  it("does not show the unused columns", async () => {
    const env = testEnv();
    const realm = await (await create(env, { name: "acme", displayName: "Acme" })).json();
    for (const field of ["allowRegistration", "allowedEmailDomains", "emailProvider", "emailSettings", "settings"])
      expect(realm).not.toHaveProperty(field);
  });

  it("leaves out a sign-in method an earlier version stored but never had", async () => {
    const env = testEnv();
    await create(env, { name: "acme", displayName: "Acme" });
    const methods = async (stored: string) => {
      await env.DB.prepare("UPDATE realms SET login_methods = ? WHERE name = 'acme'").bind(stored).run();
      return ((await (await call(env, "/api/realms/acme")).json()) as { loginMethods: string[] }).loginMethods;
    };
    expect(await methods('["password","passkey","email_otp"]')).toEqual(["password", "email_otp"]);
    expect(await methods('["social"]')).toEqual(["password"]);
  });

  it("rejects a duplicate name with 409", async () => {
    const env = testEnv();
    await create(env, { name: "acme", displayName: "One" });
    const res = await create(env, { name: "acme", displayName: "Two" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "realm_exists" } });
  });

  it.each([
    ["uppercase", { name: "Acme", displayName: "x" }],
    ["too short", { name: "ab", displayName: "x" }],
    ["leading hyphen", { name: "-acme", displayName: "x" }],
    ["trailing hyphen", { name: "acme-", displayName: "x" }],
    ["spaces", { name: "my realm", displayName: "x" }],
    ["missing display name", { name: "acme" }],
    ["blank display name", { name: "acme", displayName: "   " }],
    ["bad color", { name: "acme", displayName: "x", accentColor: "red" }],
    ["weak password length", { name: "acme", displayName: "x", passwordMinLength: 4 }],
    ["unknown field", { name: "acme", displayName: "x", surprise: true }],
  ])("rejects an invalid create: %s", async (_label, body) => {
    const res = await create(testEnv(), body);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { code: "validation_error" } });
  });

  it("lists realms oldest first", async () => {
    const env = testEnv();
    await create(env, { name: "first", displayName: "First" });
    await create(env, { name: "second", displayName: "Second" });
    const { realms } = (await (await call(env, "/api/realms")).json()) as { realms: { name: string }[] };
    expect(realms.map((realm) => realm.name).filter((name) => name !== "master")).toEqual(["first", "second"]);
  });

  it("gets a realm, and 404s for a missing one", async () => {
    const env = testEnv();
    await create(env, { name: "acme", displayName: "Acme" });
    expect((await call(env, "/api/realms/acme")).status).toBe(200);
    const missing = await call(env, "/api/realms/nope");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: "realm_not_found" } });
  });

  it("updates only the fields sent", async () => {
    const env = testEnv();
    await create(env, { name: "acme", displayName: "Acme", requireMfa: true });
    const res = await call(env, "/api/realms/acme", {
      method: "PATCH",
      body: { displayName: "Acme Core", accentColor: "#112233", passwordMinLength: 14 },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      name: "acme",
      displayName: "Acme Core",
      accentColor: "#112233",
      passwordMinLength: 14,
      requireMfa: true,
    });
  });

  it("can clear nullable fields", async () => {
    const env = testEnv();
    await create(env, { name: "acme", displayName: "Acme", accentColor: "#112233" });
    const res = await call(env, "/api/realms/acme", { method: "PATCH", body: { accentColor: null, logoUrl: null } });
    expect(await res.json()).toMatchObject({ accentColor: null, logoUrl: null });
  });

  it("refreshes updatedAt when something changes", async () => {
    const env = testEnv();
    await create(env, { name: "acme", displayName: "Acme" });
    await env.DB.prepare("UPDATE realms SET updated_at = 1 WHERE name = 'acme'").run();
    const res = await call(env, "/api/realms/acme", { method: "PATCH", body: { displayName: "Changed" } });
    const realm = (await res.json()) as { updatedAt: string };
    expect(new Date(realm.updatedAt).getTime()).toBeGreaterThan(1000);
  });

  it("refuses to change the name or send unknown fields", async () => {
    const env = testEnv();
    await create(env, { name: "acme", displayName: "Acme" });
    expect((await call(env, "/api/realms/acme", { method: "PATCH", body: { name: "other" } })).status).toBe(422);
  });

  it("rejects an idle timeout longer than the maximum session lifetime", async () => {
    const env = testEnv();
    await create(env, { name: "acme", displayName: "Acme" });
    const res = await call(env, "/api/realms/acme", { method: "PATCH", body: { sessionIdleTimeout: 90_000 } });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { issues: [{ path: "sessionIdleTimeout" }] } });
  });

  it("404s when updating a missing realm", async () => {
    expect((await call(testEnv(), "/api/realms/nope", { method: "PATCH", body: { displayName: "x" } })).status).toBe(
      404,
    );
  });

  it("deletes a realm, then 404s", async () => {
    const env = testEnv();
    await create(env, { name: "acme", displayName: "Acme" });
    const res = await call(env, "/api/realms/acme", { method: "DELETE" });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect((await call(env, "/api/realms/acme")).status).toBe(404);
    expect((await call(env, "/api/realms/acme", { method: "DELETE" })).status).toBe(404);
  });

  it("returns a JSON 404 for unknown API routes", async () => {
    const res = await call(testEnv(), "/api/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: "not_found" } });
  });
});
