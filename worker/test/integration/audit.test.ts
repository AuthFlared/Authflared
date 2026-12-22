import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { randomToken } from "../../src/lib/secret";
import { AuditEventRepository } from "../../src/repositories/audit-events";
import { SsoSessionRepository } from "../../src/repositories/sso-sessions";
import { match } from "../../src/middleware/audit-admin";
import spec from "../../../api/openapi.json";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://localhost";
const REDIRECT = "https://app.acme.co/callback";
const PASSWORD = "a-long-enough-password";
const FORM = "application/x-www-form-urlencoded";
const CLIENT = { "cf-connecting-ip": "203.0.113.7", "cf-ipcountry": "IN", "user-agent": "Mozilla/5.0 (AuditTest)" };
const ADMIN_BROWSER = { "cf-connecting-ip": "198.51.100.9", "cf-ipcountry": "AE", "user-agent": "AdminBrowser/1.0" };

type Json = Record<string, any>;
const json = async (res: Response) => (await res.json()) as Json;

/** Admin API call, from a known address. */
const api = async (
  env: Env,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) =>
  app.request(
    path,
    {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(await adminHeaders(env)), ...ADMIN_BROWSER, ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    },
    env,
  );

const events = async (env: Env, realm: string, query = "") =>
  (await json(await api(env, `/api/realms/${realm}/events${query}`))) as { events: Json[]; total: number };

const challengeOf = async (verifier: string) =>
  btoa(
    String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** A realm with a confidential client and one user who can sign in. */
async function setup() {
  const env = testEnv();
  await api(env, "/api/realms", { method: "POST", body: { name: "acme", displayName: "Acme" } });
  const made = await json(
    await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "web-app", name: "Web app", redirectUris: [REDIRECT] },
    }),
  );
  const user = await json(
    await api(env, "/api/realms/acme/users", {
      method: "POST",
      body: { email: "mia@acme.co", displayName: "Mia Chen", status: "active", emailVerified: true },
    }),
  );
  await api(env, `/api/realms/acme/users/${user.id}/password`, { method: "POST", body: { password: PASSWORD } });
  return { env, secret: made.secret as string, userId: user.id as string };
}

/** The sign-in page, then the form post. Returns the login response and the code if there was one. */
async function signIn(
  env: Env,
  options: {
    email?: string;
    password?: string;
    client?: string;
    headers?: Record<string, string>;
    origin?: string;
    cookie?: string | null;
  } = {},
) {
  const verifier = randomToken(32);
  const query = new URLSearchParams({
    response_type: "code",
    client_id: options.client ?? "web-app",
    redirect_uri: REDIRECT,
    scope: "openid profile email",
    state: "xyz",
    code_challenge: await challengeOf(verifier),
    code_challenge_method: "S256",
  });
  const page = await app.request(
    `${ORIGIN}/realms/acme/oauth/authorize?${query}`,
    { headers: options.headers ?? CLIENT },
    env,
  );
  const session = /af_login=([^;]+)/.exec(page.headers.get("set-cookie") ?? "")?.[1] ?? "";
  const res = await app.request(
    `${ORIGIN}/realms/acme/oauth/login`,
    {
      method: "POST",
      headers: {
        "content-type": FORM,
        ...(options.cookie === null ? {} : { cookie: `af_login=${options.cookie ?? session}` }),
        ...(options.origin ? { origin: options.origin } : {}),
        ...(options.headers ?? CLIENT),
      },
      body: new URLSearchParams({
        session,
        email: options.email ?? "mia@acme.co",
        password: options.password ?? PASSWORD,
      }),
    },
    env,
  );
  const location = res.headers.get("location");
  return { res, code: location ? new URL(location).searchParams.get("code") : null, verifier };
}

const basic = (id: string, secret: string) =>
  `Basic ${btoa(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`)}`;
const token = (env: Env, body: Record<string, string>, headers: Record<string, string> = {}) =>
  app.request(
    `${ORIGIN}/realms/acme/oauth/token`,
    { method: "POST", headers: { "content-type": FORM, ...CLIENT, ...headers }, body: new URLSearchParams(body) },
    env,
  );

describe("audit log: sign-ins", () => {
  it("records a successful sign-in with who, which client, and where from", async () => {
    const { env, userId } = await setup();
    const { code } = await signIn(env);
    expect(code).toBeTruthy();
    const { events: list } = await events(env, "acme", "?type=login");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      category: "authentication",
      type: "login",
      outcome: "success",
      reason: null,
      actorId: userId,
      actorEmail: "mia@acme.co",
      clientId: "web-app",
      ip: "203.0.113.7",
      country: "IN",
      userAgent: "Mozilla/5.0 (AuditTest)",
    });
    expect(new Date(list[0].occurredAt).getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it("records each kind of failed sign-in with its reason, while the page says the same thing to the person", async () => {
    const { env, userId } = await setup();
    await api(env, "/api/realms/acme/users", { method: "POST", body: { email: "off@acme.co", status: "disabled" } });
    const wrong = await signIn(env, { password: "not-the-password" });
    const unknown = await signIn(env, { email: "ghost@acme.co" });
    const disabled = await signIn(env, { email: "off@acme.co" });
    const empty = await signIn(env, { password: "" });
    expect([wrong.res.status, unknown.res.status, disabled.res.status]).toEqual([401, 401, 401]);
    // The person learns nothing from the difference: same message for a wrong password, an unknown email and a disabled user.
    for (const attempt of [wrong, unknown, disabled])
      expect(await attempt.res.text()).toContain("Invalid email or password.");

    const { events: list } = await events(env, "acme", "?outcome=failure&type=login");
    const byReason = Object.fromEntries(list.map((event) => [event.reason, event]));
    expect(byReason.wrong_password).toMatchObject({
      actorId: userId,
      actorEmail: "mia@acme.co",
      clientId: "web-app",
      ip: "203.0.113.7",
      country: "IN",
    });
    expect(byReason.unknown_user).toMatchObject({ actorId: null, actorEmail: "ghost@acme.co" });
    expect(byReason.user_disabled).toMatchObject({ actorEmail: "off@acme.co" });
    expect(byReason.missing_fields).toBeTruthy();
    expect(empty.res.status).toBe(400);
  });

  it("shows a lock-out: five wrong passwords, then account_locked even with the right one", async () => {
    const { env } = await setup();
    for (let i = 0; i < 5; i += 1) await signIn(env, { password: "wrong-password" });
    const locked = await signIn(env);
    expect(locked.code).toBeNull();
    const { events: list } = await events(env, "acme", "?type=login&outcome=failure");
    expect(list.filter((event) => event.reason === "wrong_password")).toHaveLength(5);
    expect(list.filter((event) => event.reason === "account_locked")).toHaveLength(1);
  });

  it("records forged or stale sign-in posts", async () => {
    const { env } = await setup();
    await signIn(env, { origin: "https://evil.example" });
    await signIn(env, { cookie: "someone-elses-cookie" });
    await signIn(env, { cookie: null });
    const reasons = (await events(env, "acme", "?type=login&outcome=failure")).events
      .map((event) => event.reason)
      .sort();
    expect(reasons).toEqual(["cross_origin", "session_mismatch", "session_mismatch"]);
  });

  it("records refused authorization requests but not ordinary page views", async () => {
    const { env } = await setup();
    const ok = new URLSearchParams({
      response_type: "code",
      client_id: "web-app",
      redirect_uri: REDIRECT,
      scope: "openid",
      code_challenge: "a".repeat(43),
      code_challenge_method: "S256",
    });
    await app.request(`${ORIGIN}/realms/acme/oauth/authorize?${ok}`, { headers: CLIENT }, env);
    await app.request(
      `${ORIGIN}/realms/acme/oauth/authorize?${new URLSearchParams({ ...Object.fromEntries(ok), client_id: "nope" })}`,
      { headers: CLIENT },
      env,
    );
    await app.request(
      `${ORIGIN}/realms/acme/oauth/authorize?${new URLSearchParams({ ...Object.fromEntries(ok), redirect_uri: "https://evil.example/cb" })}`,
      { headers: CLIENT },
      env,
    );
    const { events: list } = await events(env, "acme", "?type=authorize");
    expect(list.map((event) => event.reason).sort()).toEqual(["redirect_uri_mismatch", "unknown_client"]);
    expect(list.every((event) => event.outcome === "failure" && event.ip === "203.0.113.7")).toBe(true);
    expect(list.find((event) => event.reason === "unknown_client")?.clientId).toBe("nope");
  });

  it("does not let a failed log write break signing in", async () => {
    const { env } = await setup();
    await env.DB.prepare("DROP TABLE audit_events").run();
    const { code, res } = await signIn(env);
    expect(res.status).toBe(302);
    expect(code).toBeTruthy();
  });
});

describe("audit log: tokens and logout", () => {
  it("records the code exchange, a refresh, and a failed exchange", async () => {
    const { env, secret, userId } = await setup();
    const { code, verifier } = await signIn(env);
    const exchanged = await json(
      await token(
        env,
        { grant_type: "authorization_code", code: code!, redirect_uri: REDIRECT, code_verifier: verifier },
        { authorization: basic("web-app", secret) },
      ),
    );
    await token(
      env,
      { grant_type: "refresh_token", refresh_token: exchanged.refresh_token },
      { authorization: basic("web-app", secret) },
    );
    await token(
      env,
      { grant_type: "authorization_code", code: "bogus", redirect_uri: REDIRECT, code_verifier: verifier },
      { authorization: basic("web-app", secret) },
    );
    await token(
      env,
      { grant_type: "authorization_code", code: "x", redirect_uri: REDIRECT },
      { authorization: basic("web-app", "wrong-secret") },
    );

    const { events: list } = await events(env, "acme", "?category=authentication");
    const find = (type: string, outcome: string) =>
      list.find((event) => event.type === type && event.outcome === outcome);
    expect(find("token", "success")).toMatchObject({
      actorId: userId,
      actorEmail: "mia@acme.co",
      clientId: "web-app",
      ip: "203.0.113.7",
      country: "IN",
    });
    expect(find("refresh", "success")).toMatchObject({ actorId: userId, clientId: "web-app" });
    expect(find("token", "failure")).toMatchObject({
      reason: expect.stringMatching(/^(invalid_grant|invalid_client)$/),
      clientId: "web-app",
      ip: "203.0.113.7",
    });
    expect(
      list
        .filter((event) => event.type === "token" && event.outcome === "failure")
        .map((event) => event.reason)
        .sort(),
    ).toEqual(["invalid_client", "invalid_grant"]);
  });

  it("records a logout, but only when a real token was revoked", async () => {
    const { env, secret, userId } = await setup();
    const { code, verifier } = await signIn(env);
    const tokens = await json(
      await token(
        env,
        { grant_type: "authorization_code", code: code!, redirect_uri: REDIRECT, code_verifier: verifier },
        { authorization: basic("web-app", secret) },
      ),
    );
    const revoke = (body: Record<string, string>, authorization?: string) =>
      app.request(
        `${ORIGIN}/realms/acme/oauth/revoke`,
        {
          method: "POST",
          headers: { "content-type": FORM, ...CLIENT, ...(authorization ? { authorization } : {}) },
          body: new URLSearchParams(body),
        },
        env,
      );
    await revoke({ token: "no-such-token" }, basic("web-app", secret));
    expect((await events(env, "acme", "?type=logout")).events).toHaveLength(0);
    await revoke({ token: tokens.refresh_token }, basic("web-app", secret));
    await revoke({ token: tokens.refresh_token }, basic("web-app", "wrong"));
    const { events: list } = await events(env, "acme", "?type=logout");
    expect(list).toHaveLength(2);
    expect(list.find((event) => event.outcome === "success")).toMatchObject({
      actorId: userId,
      actorEmail: "mia@acme.co",
      clientId: "web-app",
      ip: "203.0.113.7",
    });
    expect(list.find((event) => event.outcome === "failure")?.reason).toBe("invalid_client");
  });

  it("never stores a password, client secret or token anywhere in the log", async () => {
    const { env, secret } = await setup();
    const { code, verifier } = await signIn(env, { password: "wrong-password-xyz" });
    const ok = await signIn(env);
    const tokens = await json(
      await token(
        env,
        { grant_type: "authorization_code", code: ok.code!, redirect_uri: REDIRECT, code_verifier: ok.verifier },
        { authorization: basic("web-app", secret) },
      ),
    );
    void code;
    void verifier;
    await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "second", name: "Second", redirectUris: [REDIRECT] },
    });
    const all = JSON.stringify([
      ...(await events(env, "acme", "?limit=100")).events,
      ...(await events(env, "master", "?limit=100")).events,
    ]);
    for (const secretValue of [
      PASSWORD,
      "wrong-password-xyz",
      secret,
      tokens.access_token,
      tokens.refresh_token,
      ok.code!,
      "afs_",
    ]) {
      expect(all, `the log must not contain ${secretValue.slice(0, 6)}…`).not.toContain(secretValue);
    }
  });
});

describe("audit log: admin actions", () => {
  it("records who changed what: everything in the realm's own log, changes to a realm in the master log too", async () => {
    const { env } = await setup();
    const { events: master } = await events(env, "master", "?category=admin&type=realm.create");
    expect(master).toHaveLength(1);
    expect(master[0]).toMatchObject({
      outcome: "success",
      actorEmail: "admin@test.example",
      targetType: "realm",
      targetLabel: "acme",
      ip: "198.51.100.9",
      country: "AE",
      userAgent: "AdminBrowser/1.0",
    });
    const { events: acme } = await events(env, "acme", "?category=admin");
    expect(acme.map((event) => event.type).sort()).toEqual(["client.create", "user.create", "user.set_password"]);
    expect(acme.find((event) => event.type === "user.create")).toMatchObject({
      targetType: "user",
      targetLabel: "mia@acme.co",
      actorEmail: "admin@test.example",
    });
    expect(acme.find((event) => event.type === "client.create")).toMatchObject({
      targetType: "client",
      targetLabel: "web-app",
    });
  });

  it("has a name for every change the admin API can make, so none goes unrecorded", () => {
    const changes = Object.entries(spec.paths).flatMap(([path, operations]) =>
      Object.keys(operations)
        .filter((method) => path.startsWith("/api/") && ["post", "put", "patch", "delete"].includes(method))
        .map((method) => [method.toUpperCase(), path.replace(/[{}]/g, "")] as const),
    );
    expect(changes.length).toBeGreaterThan(25);
    expect(changes.filter(([method, path]) => !match(method, path))).toEqual([]);
  });

  it("records a change to a realm in its own log and the master realm's, once each", async () => {
    const { env } = await setup();
    await api(env, "/api/realms/acme", { method: "PATCH", body: { requireMfa: true } });
    await api(env, "/api/realms/master", { method: "PATCH", body: { displayName: "Admins" } });
    const { events: acme } = await events(env, "acme", "?type=realm.update");
    expect(acme).toHaveLength(1);
    expect(acme[0]).toMatchObject({ outcome: "success", targetLabel: "acme", details: { fields: ["requireMfa"] } });
    const { events: master } = await events(env, "master", "?type=realm.update");
    expect(master.map((event) => event.targetLabel).sort()).toEqual(["acme", "master"]);
  });

  it("records what a role or service account is allowed to do, email domains, and ended sessions, by name", async () => {
    const { env, userId } = await setup();
    const post = async (path: string, body: unknown) =>
      json(await api(env, `/api/realms/acme/${path}`, { method: "POST", body }));
    const role = await post("roles", { name: "billing" });
    const { client } = await post("clients", { clientId: "ci-bot", name: "CI", grantTypes: ["client_credentials"] });
    await api(env, `/api/realms/acme/roles/${role.id}/permissions`, { method: "PUT", body: { permissions: [] } });
    await api(env, `/api/realms/acme/clients/${client.id}/service-roles`, {
      method: "PUT",
      body: { roleIds: [role.id] },
    });
    await api(env, `/api/realms/acme/clients/${client.id}/service-scopes`, { method: "PUT", body: { scopes: [] } });
    const domain = await post("domains", { domain: "acme.co" });
    await api(env, `/api/realms/acme/domains/${domain.id}`, { method: "DELETE" });
    const realm = await json(await api(env, "/api/realms/acme"));
    const sessions = new SsoSessionRepository(env.DB, realm.id);
    await sessions.create({ userId, mfa: false }, 3600);
    const [session] = (await sessions.listActive(3600, { limit: 1, offset: 0 })).sessions;
    await api(env, `/api/realms/acme/sessions/${session.id}`, { method: "DELETE" });

    const { events: list } = await events(env, "acme", "?category=admin&limit=100");
    const recorded = (type: string) => list.find((event) => event.type === type);
    expect(recorded("role.set_permissions")).toMatchObject({ outcome: "success", targetLabel: "billing" });
    expect(recorded("client.set_service_roles")).toMatchObject({ outcome: "success", targetLabel: "ci-bot" });
    expect(recorded("client.set_service_scopes")).toMatchObject({
      outcome: "success",
      targetLabel: "ci-bot",
      details: { service: true },
    });
    expect(recorded("domain.create")).toMatchObject({ outcome: "success", targetLabel: "acme.co" });
    expect(recorded("domain.delete")).toMatchObject({ outcome: "success", targetLabel: "acme.co" });
    expect(recorded("session.revoke")).toMatchObject({ outcome: "success", targetLabel: "mia@acme.co" });
    const created = list.filter((event) => event.type === "client.create");
    expect(created.find((event) => event.targetLabel === "ci-bot")?.details.service).toBe(true);
    expect(created.find((event) => event.targetLabel === "web-app")?.details.service).toBeUndefined();
  });

  it("keeps which fields an update touched (never the values) and remembers deleted things by name", async () => {
    const { env, userId } = await setup();
    await api(env, `/api/realms/acme/users/${userId}`, {
      method: "PATCH",
      body: { displayName: "Mia C.", status: "disabled" },
    });
    await api(env, `/api/realms/acme/users/${userId}`, { method: "DELETE" });
    const { events: list } = await events(env, "acme", "?type=user.update");
    expect(list[0].details).toMatchObject({ fields: ["displayName", "status"], status: 200 });
    expect(JSON.stringify(list[0])).not.toContain("Mia C.");
    const deleted = (await events(env, "acme", "?type=user.delete")).events[0];
    expect(deleted).toMatchObject({ outcome: "success", targetId: userId, targetLabel: "mia@acme.co" });
  });

  it("records refused changes with the reason", async () => {
    const { env } = await setup();
    await api(env, "/api/realms/acme/users", { method: "POST", body: { email: "mia@acme.co" } }); // duplicate
    await api(env, "/api/realms/acme/users", { method: "POST", body: { email: "not-an-email" } }); // invalid
    await api(env, "/api/realms/master", { method: "DELETE" }); // protected
    const { events: acme } = await events(env, "acme", "?outcome=failure");
    expect(acme.map((event) => event.reason).sort()).toEqual(["user_exists", "validation_error"]);
    const refused = (await events(env, "master", "?type=realm.delete")).events[0];
    expect(refused).toMatchObject({ outcome: "failure", reason: "realm_protected", targetLabel: "master" });
  });

  it("records password sets and secret rotations without the new values", async () => {
    const { env, userId } = await setup();
    const rotated = await json(
      await api(
        env,
        `/api/realms/acme/clients/${(await json(await api(env, "/api/realms/acme/clients"))).clients[0].id}/rotate-secret`,
        { method: "POST" },
      ),
    );
    await api(env, `/api/realms/acme/users/${userId}/password`, {
      method: "POST",
      body: { password: "brand-new-password-1" },
    });
    const { events: list } = await events(env, "acme", "?category=admin");
    expect(list.some((event) => event.type === "client.rotate_secret" && event.outcome === "success")).toBe(true);
    expect(list.some((event) => event.type === "user.set_password" && event.outcome === "success")).toBe(true);
    const text = JSON.stringify(list);
    expect(text).not.toContain(rotated.secret);
    expect(text).not.toContain("brand-new-password-1");
  });

  it("keeps a deleted realm's history in the master log", async () => {
    const { env } = await setup();
    await api(env, "/api/realms/acme", { method: "DELETE" });
    const { events: master } = await events(env, "master", "?category=admin");
    expect(master.map((event) => event.type)).toEqual(expect.arrayContaining(["realm.create", "realm.delete"]));
    expect(master.find((event) => event.type === "realm.delete")).toMatchObject({
      outcome: "success",
      targetLabel: "acme",
    });
    expect(
      (
        await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM audit_events WHERE realm_id NOT IN (SELECT id FROM realms)",
        ).first<{ n: number }>()
      )?.n,
    ).toBe(0);
  });

  it("records a refused admin request with a bad token, but not anonymous requests", async () => {
    const { env } = await setup();
    await app.request("/api/realms", { headers: { authorization: "Bearer not-a-real-token", ...CLIENT } }, env);
    await app.request("/api/realms", { headers: { authorization: "Basic abc", ...CLIENT } }, env);
    await app.request("/api/realms", { headers: CLIENT }, env);
    await app.request("/api/realms", { headers: CLIENT }, env);
    const { events: list } = await events(env, "master", "?type=admin_access");
    expect(list.map((event) => event.reason).sort()).toEqual(["bad_signature", "malformed_header"]);
    expect(list.every((event) => event.outcome === "failure" && event.ip === "203.0.113.7")).toBe(true);
    expect(list[0].details).toMatchObject({ method: "GET", path: "/api/realms" });
  });

  it("records a logged-out administrator's token as session_ended", async () => {
    const { env } = await setup();
    const headers = await adminHeaders(env);
    const family = await env.DB.prepare(
      "SELECT family_id FROM refresh_tokens WHERE realm_id = (SELECT id FROM realms WHERE name = 'master') LIMIT 1",
    ).first<{ family_id: string }>();
    await env.DB.prepare("UPDATE refresh_tokens SET revoked_at = 1 WHERE family_id = ?").bind(family!.family_id).run();
    const res = await app.request("/api/realms", { headers: { ...headers, ...CLIENT } }, env);
    expect(res.status).toBe(401);
    const reasons = await env.DB.prepare("SELECT reason FROM audit_events WHERE type = 'admin_access'").all<{
      reason: string;
    }>();
    expect(reasons.results.map((row) => row.reason)).toEqual(["session_ended"]);
  });
});

describe("audit log: reading it", () => {
  async function seeded() {
    const { env } = await setup();
    const realm = (await env.DB.prepare("SELECT id FROM realms WHERE name = 'acme'").first<{ id: string }>())!.id;
    const repo = new AuditEventRepository(env.DB, realm);
    await env.DB.prepare("DELETE FROM audit_events WHERE realm_id = ?").bind(realm).run();
    const now = Math.floor(Date.now() / 1000);
    await repo.record(
      {
        category: "authentication",
        type: "login",
        outcome: "success",
        actorEmail: "ann@acme.co",
        clientId: "web-app",
        ip: "10.0.0.1",
      },
      now - 300,
    );
    await repo.record(
      {
        category: "authentication",
        type: "login",
        outcome: "failure",
        reason: "wrong_password",
        actorEmail: "bob@acme.co",
        clientId: "mobile",
        ip: "10.0.0.2",
      },
      now - 200,
    );
    await repo.record(
      {
        category: "admin",
        type: "user.create",
        outcome: "success",
        actorEmail: "root@x.co",
        targetType: "user",
        targetLabel: "carol@acme.co",
        ip: "10.0.0.1",
      },
      now - 100,
    );
    return { env, repo, now };
  }

  it("lists newest first and counts the total", async () => {
    const { env } = await seeded();
    const { events: list, total } = await events(env, "acme");
    expect(total).toBe(3);
    expect(list.map((event) => event.type)).toEqual(["user.create", "login", "login"]);
    expect(list[1].reason).toBe("wrong_password");
  });

  it("filters by category, outcome and type", async () => {
    const { env } = await seeded();
    expect((await events(env, "acme", "?category=admin")).total).toBe(1);
    expect((await events(env, "acme", "?outcome=failure")).events.map((event) => event.actorEmail)).toEqual([
      "bob@acme.co",
    ]);
    expect((await events(env, "acme", "?type=login&outcome=success")).events.map((event) => event.actorEmail)).toEqual([
      "ann@acme.co",
    ]);
  });

  it("searches actor, client, target, IP and reason, ignoring case", async () => {
    const { env } = await seeded();
    const find = async (term: string) => (await events(env, "acme", `?search=${encodeURIComponent(term)}`)).total;
    expect(await find("BOB@")).toBe(1);
    expect(await find("mobile")).toBe(1);
    expect(await find("carol")).toBe(1);
    expect(await find("10.0.0.1")).toBe(2);
    expect(await find("wrong_pass")).toBe(1);
    expect(await find("no-such-thing")).toBe(0);
  });

  it("pages with limit and offset", async () => {
    const { env } = await seeded();
    const first = await events(env, "acme", "?limit=2");
    const second = await events(env, "acme", "?limit=2&offset=2");
    expect(first.total).toBe(3);
    expect(first.events).toHaveLength(2);
    expect(second.events).toHaveLength(1);
    expect(new Set([...first.events, ...second.events].map((event) => event.id)).size).toBe(3);
    expect((await api(env, "/api/realms/acme/events?limit=1000")).status).toBe(422);
  });

  it("summarises the last 24 hours", async () => {
    const { env, repo, now } = await seeded();
    await repo.record(
      { category: "authentication", type: "login", outcome: "success", ip: "10.0.0.9" },
      now - 3 * 86_400,
    ); // too old for the summary
    const summary = await json(await api(env, "/api/realms/acme/events/summary"));
    expect(summary).toEqual({ total: 3, succeeded: 2, failed: 1, uniqueIps: 2 });
  });

  it("keeps each realm's log to itself, answers 404 for an unknown realm, and needs an admin", async () => {
    const { env } = await seeded();
    await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
    expect((await events(env, "other", "?category=authentication")).total).toBe(0);
    expect((await events(env, "acme", "?search=other")).events.every((event) => event.targetLabel !== "other")).toBe(
      true,
    );
    expect((await api(env, "/api/realms/nope/events")).status).toBe(404);
    expect((await app.request("/api/realms/acme/events", {}, env)).status).toBe(401);
    expect((await app.request("/api/realms/acme/events/summary", {}, env)).status).toBe(401);
  });

  it("has no way to write or delete events through the API", async () => {
    const { env } = await seeded();
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      const res = await api(env, "/api/realms/acme/events", { method, body: {} });
      expect(res.status, method).toBeGreaterThanOrEqual(400);
    }
    expect((await events(env, "acme")).total).toBe(3);
  });

  it("purges events past the retention window and keeps the rest", async () => {
    const { env, repo, now } = await seeded();
    await repo.record(
      { category: "authentication", type: "login", outcome: "failure", reason: "old", ip: "10.9.9.9" },
      now - 91 * 86_400,
    );
    await repo.purgeExpired(now);
    const { events: list } = await events(env, "acme");
    expect(list).toHaveLength(3);
    expect(list.some((event) => event.reason === "old")).toBe(false);
  });

  it("strips control characters and cuts long values to size", async () => {
    const { env, repo } = await seeded();
    await repo.record({
      category: "authentication",
      type: "login",
      outcome: "failure",
      actorEmail: "a\nb@x.co",
      userAgent: `Agent\u0000${"x".repeat(1000)}`,
    });
    const stored = (await events(env, "acme", "?search=b@x.co")).events[0];
    expect(stored.actorEmail).toBe("a b@x.co");
    expect(stored.userAgent.length).toBe(300);
    expect(stored.userAgent).not.toContain("\u0000");
  });
});
