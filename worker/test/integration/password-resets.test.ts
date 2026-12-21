import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { randomToken } from "../../src/lib/secret";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const FORM = "application/x-www-form-urlencoded";
const REDIRECT = "https://app.acme.co/callback";
const OLD_PASSWORD = "the-old-long-password";
const NEW_PASSWORD = "a-brand-new-password";
const SCOPE = "users:reset_password";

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
const basic = (id: string, secret: string) =>
  `Basic ${btoa(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`)}`;

const tokenReq = (env: Env, body: Record<string, string>, auth?: string, realm = "acme") =>
  app.request(
    `${ORIGIN}/realms/${realm}/oauth/token`,
    {
      method: "POST",
      headers: { "content-type": FORM, ...(auth ? { authorization: auth } : {}) },
      body: new URLSearchParams(body),
    },
    env,
  );

const challengeOf = async (verifier: string) =>
  btoa(
    String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const allow = (env: Env, id: string, scopes: string[]) =>
  env.DB.prepare("UPDATE clients SET service_scopes = ? WHERE id = ?").bind(JSON.stringify(scopes), id).run();

/** A realm with a login client, a service client allowed to reset passwords, and one active person with a password. */
async function setup(options: { allowed?: string[] } = {}) {
  const env = testEnv();
  await api(env, "/api/realms", { method: "POST", body: { name: "acme", displayName: "Acme Corp" } });
  await api(env, "/api/realms/acme/clients", {
    method: "POST",
    body: { clientId: "web-app", name: "Web app", redirectUris: [REDIRECT] },
  });
  const svc = await json<{ client: { id: string }; secret: string }>(
    await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "reset-service", name: "Reset service", grantTypes: ["client_credentials"] },
    }),
  );
  await allow(env, svc.client.id, options.allowed ?? [SCOPE]);
  const user = await json<{ id: string }>(
    await api(env, "/api/realms/acme/users", {
      method: "POST",
      body: { email: "mia@acme.co", status: "active", emailVerified: true },
    }),
  );
  await api(env, `/api/realms/acme/users/${user.id}/password`, { method: "POST", body: { password: OLD_PASSWORD } });
  return { env, userId: user.id, secret: svc.secret, svcId: svc.client.id };
}

async function serviceToken(env: Env, secret: string, scope = SCOPE) {
  const res = await tokenReq(env, { grant_type: "client_credentials", scope }, basic("reset-service", secret));
  return { res, token: res.status === 200 ? ((await res.json()) as { access_token: string }).access_token : "" };
}

const requestReset = (env: Env, token: string | null, body: unknown, realm = "acme") =>
  app.request(
    `${ORIGIN}/realms/${realm}/password-resets`,
    {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    },
    env,
  );

const tokenOf = (url: string) => url.split("/password-reset/")[1];
const page = (env: Env, token: string, realm = "acme") =>
  app.request(`${ORIGIN}/realms/${realm}/password-reset/${token}`, {}, env);
const submit = (env: Env, token: string, form: Record<string, string>, headers: Record<string, string> = {}) =>
  app.request(
    `${ORIGIN}/realms/acme/password-reset/${token}`,
    { method: "POST", headers: { "content-type": FORM, ...headers }, body: new URLSearchParams(form) },
    env,
  );

/** Walks the real sign-in flow and returns the login response (a redirect with a code on success). */
async function signIn(env: Env, email: string, password: string) {
  const verifier = randomToken(32);
  const q = new URLSearchParams({
    response_type: "code",
    client_id: "web-app",
    redirect_uri: REDIRECT,
    scope: "openid",
    code_challenge: await challengeOf(verifier),
    code_challenge_method: "S256",
  });
  const auth = await app.request(`${ORIGIN}/realms/acme/oauth/authorize?${q}`, {}, env);
  const session = /af_login=([^;]+)/.exec(auth.headers.get("set-cookie") ?? "")![1];
  return app.request(
    `${ORIGIN}/realms/acme/oauth/login`,
    {
      method: "POST",
      headers: { "content-type": FORM, cookie: `af_login=${session}` },
      body: new URLSearchParams({ session, email, password }),
    },
    env,
  );
}

const auditTypes = async (env: Env) =>
  (await env.DB.prepare("SELECT type, outcome, reason FROM audit_events WHERE type LIKE 'password_reset.%'").all())
    .results as { type: string; outcome: string; reason: string | null }[];

describe("POST /realms/{realm}/password-resets", () => {
  it("requires a service token that holds the reset scope", async () => {
    const { env, secret, svcId } = await setup();
    expect((await requestReset(env, null, { email: "mia@acme.co" })).status).toBe(401);
    expect((await requestReset(env, "not.a.token", { email: "mia@acme.co" })).status).toBe(401);

    // a client that may only invite cannot reset: the token endpoint will not even issue the scope
    await allow(env, svcId, ["users:invite"]);
    expect((await serviceToken(env, secret)).res.status).toBe(400);
  });

  it("revokes at once when the client loses its scope, before the token expires", async () => {
    const { env, secret, svcId } = await setup();
    const { token } = await serviceToken(env, secret);
    expect((await requestReset(env, token, { email: "mia@acme.co" })).status).toBe(200);
    await allow(env, svcId, []);
    expect((await requestReset(env, token, { email: "mia@acme.co" })).status).toBe(401);
  });

  it("is bound to the realm that issued the token", async () => {
    const { env, secret } = await setup();
    await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
    const { token } = await serviceToken(env, secret);
    expect((await requestReset(env, token, { email: "mia@acme.co" }, "other")).status).toBe(401);
  });

  it("returns a link for an active person; asking again replaces it", async () => {
    const { env, secret, userId } = await setup();
    const { token } = await serviceToken(env, secret);
    const first = await json(await requestReset(env, token, { email: "  Mia@Acme.co " }));
    expect(first).toMatchObject({ userId, status: "active" });
    expect(first.resetUrl).toMatch(new RegExp(`^${ORIGIN}/realms/acme/password-reset/[A-Za-z0-9_-]{43}$`));

    const second = await json(await requestReset(env, token, { email: "mia@acme.co" }));
    expect(second.resetUrl).not.toBe(first.resetUrl);
    expect((await page(env, tokenOf(first.resetUrl))).status).toBe(400); // the older link is dead
    expect((await page(env, tokenOf(second.resetUrl))).status).toBe(200);
    expect(await auditTypes(env)).toEqual([
      { type: "password_reset.request", outcome: "success", reason: null },
      { type: "password_reset.request", outcome: "success", reason: null },
    ]);
  });

  it("never issues a link for an unknown, invited, or disabled person, and never creates a user", async () => {
    const { env, secret } = await setup();
    const { token } = await serviceToken(env, secret);
    await api(env, "/api/realms/acme/users", { method: "POST", body: { email: "new@acme.co", status: "invited" } });
    await api(env, "/api/realms/acme/users", { method: "POST", body: { email: "off@acme.co", status: "disabled" } });

    expect(await json(await requestReset(env, token, { email: "nobody@acme.co" }))).toEqual({
      userId: null,
      status: null,
      resetUrl: null,
      expiresAt: null,
    });
    expect(await json(await requestReset(env, token, { email: "new@acme.co" }))).toMatchObject({
      status: "invited",
      resetUrl: null,
    });
    expect(await json(await requestReset(env, token, { email: "off@acme.co" }))).toMatchObject({
      status: "disabled",
      resetUrl: null,
    });
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'nobody@acme.co'").first<{
      n: number;
    }>();
    expect(count?.n).toBe(0);
    expect((await auditTypes(env)).map((e) => e.reason)).toEqual(["unknown_user", "user_invited", "user_disabled"]);
  });

  it("validates the request: email, unknown fields, and continue URLs outside the realm's registered apps", async () => {
    const { env, secret } = await setup();
    const { token } = await serviceToken(env, secret);
    expect((await requestReset(env, token, { email: "not-an-email" })).status).toBe(400);
    expect((await requestReset(env, token, { email: "mia@acme.co", password: "x" })).status).toBe(400);
    expect(
      (await requestReset(env, token, { email: "mia@acme.co", continueUrl: "https://evil.example/phish" })).status,
    ).toBe(400);
    expect((await requestReset(env, token, { email: "mia@acme.co", continueUrl: "javascript:alert(1)" })).status).toBe(
      400,
    );
    expect(
      (await requestReset(env, token, { email: "mia@acme.co", continueUrl: "https://app.acme.co/signin" })).status,
    ).toBe(200);
  });
});

describe("the reset page", () => {
  async function resetLink(continueUrl?: string) {
    const ctx = await setup();
    const { token } = await serviceToken(ctx.env, ctx.secret);
    const res = await json(
      await requestReset(ctx.env, token, { email: "mia@acme.co", ...(continueUrl ? { continueUrl } : {}) }),
    );
    return { ...ctx, link: tokenOf(res.resetUrl as string) };
  }

  it("shows the form for a live link, with no caching and nothing sent to other sites", async () => {
    const { env, link } = await resetLink();
    const res = await page(env, link);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
    expect(await res.text()).toContain("mia@acme.co");
  });

  it("answers an unknown token as an expired link, and an unknown realm as not found", async () => {
    const { env, link } = await resetLink();
    expect((await page(env, randomToken(32))).status).toBe(400);
    expect((await page(env, link, "nope")).status).toBe(404);
  });

  it("changes the password once: the old one stops working, the new one works, and the link dies", async () => {
    const { env, link } = await resetLink();
    expect((await submit(env, link, { password: NEW_PASSWORD, confirm: NEW_PASSWORD })).status).toBe(200);
    expect((await signIn(env, "mia@acme.co", OLD_PASSWORD)).status).not.toBe(302);
    const ok = await signIn(env, "mia@acme.co", NEW_PASSWORD);
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).toContain("code=");

    expect(
      (await submit(env, link, { password: "another-long-password", confirm: "another-long-password" })).status,
    ).toBe(400);
    expect((await page(env, link)).status).toBe(400);
    expect((await auditTypes(env)).map((e) => `${e.type}:${e.outcome}`)).toContain("password_reset.complete:success");
  });

  it("ends the person's other sign-ins and lifts a lockout", async () => {
    const { env, link, userId } = await resetLink();
    const realm = await env.DB.prepare("SELECT realm_id AS id FROM users WHERE id = ?")
      .bind(userId)
      .first<{ id: string }>();
    const client = await env.DB.prepare("SELECT id FROM clients WHERE client_id = 'web-app'").first<{ id: string }>();
    await env.DB.prepare("UPDATE users SET failed_login_count = 5, locked_until = 4102444800 WHERE id = ?")
      .bind(userId)
      .run();
    await env.DB.prepare(
      "INSERT INTO sso_sessions (id, realm_id, user_id, auth_time, last_seen_at, expires_at) VALUES (?, ?, ?, 1, 1, 4102444800)",
    )
      .bind(randomToken(16), realm!.id, userId)
      .run();
    await env.DB.prepare(
      "INSERT INTO refresh_tokens (id, realm_id, client_ref, user_id, family_id, expires_at) VALUES (?, ?, ?, ?, ?, 4102444800)",
    )
      .bind(randomToken(16), realm!.id, client!.id, userId, randomToken(16))
      .run();

    expect((await submit(env, link, { password: NEW_PASSWORD, confirm: NEW_PASSWORD })).status).toBe(200);

    const user = await env.DB.prepare("SELECT failed_login_count AS f, locked_until AS l FROM users WHERE id = ?")
      .bind(userId)
      .first<{ f: number; l: number | null }>();
    expect(user).toEqual({ f: 0, l: null });
    const sessions = await env.DB.prepare("SELECT COUNT(*) AS n FROM sso_sessions WHERE user_id = ?")
      .bind(userId)
      .first<{ n: number }>();
    expect(sessions?.n).toBe(0);
    const live = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL",
    )
      .bind(userId)
      .first<{ n: number }>();
    expect(live?.n).toBe(0);
  });

  it("rejects a weak, mismatched or oversized password without spending the link", async () => {
    const { env, link } = await resetLink();
    expect((await submit(env, link, { password: "short", confirm: "short" })).status).toBe(400);
    expect((await submit(env, link, { password: NEW_PASSWORD, confirm: "different-password-123" })).status).toBe(400);
    expect((await submit(env, link, { password: "x".repeat(1025), confirm: "x".repeat(1025) })).status).toBe(400);
    expect((await page(env, link)).status).toBe(200); // still usable
    expect((await submit(env, link, { password: NEW_PASSWORD, confirm: NEW_PASSWORD })).status).toBe(200);
  });

  it("refuses a form post from another origin", async () => {
    const { env, link } = await resetLink();
    expect(
      (await submit(env, link, { password: NEW_PASSWORD, confirm: NEW_PASSWORD }, { origin: "https://evil.example" }))
        .status,
    ).toBe(400);
    expect((await signIn(env, "mia@acme.co", OLD_PASSWORD)).status).toBe(302); // nothing changed
  });

  it("refuses an expired link, and a link whose person was disabled after it was issued", async () => {
    const a = await resetLink();
    await a.env.DB.prepare("UPDATE password_resets SET expires_at = 1").run();
    expect((await submit(a.env, a.link, { password: NEW_PASSWORD, confirm: NEW_PASSWORD })).status).toBe(400);

    const b = await resetLink();
    await b.env.DB.prepare("UPDATE users SET status = 'disabled' WHERE email = 'mia@acme.co'").run();
    expect((await submit(b.env, b.link, { password: NEW_PASSWORD, confirm: NEW_PASSWORD })).status).toBe(400);
    expect((await page(b.env, b.link)).status).toBe(400);
    const row = await b.env.DB.prepare("SELECT status FROM users WHERE email = 'mia@acme.co'").first<{
      status: string;
    }>();
    expect(row?.status).toBe("disabled");
  });

  it("refuses everything while the realm is disabled", async () => {
    const { env, link } = await resetLink();
    await api(env, "/api/realms/acme", { method: "PATCH", body: { status: "disabled" } });
    expect((await page(env, link)).status).toBe(403);
    expect((await submit(env, link, { password: NEW_PASSWORD, confirm: NEW_PASSWORD })).status).toBe(403);
  });

  it("sends the person back to the registered application when one was named", async () => {
    const { env, link } = await resetLink("https://app.acme.co/signin");
    const res = await submit(env, link, { password: NEW_PASSWORD, confirm: NEW_PASSWORD });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://app.acme.co/signin");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
