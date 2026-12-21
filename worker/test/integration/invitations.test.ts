import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { verifyJwt, type PublicJwk } from "../../src/lib/jwt";
import { randomToken } from "../../src/lib/secret";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const FORM = "application/x-www-form-urlencoded";
const REDIRECT = "https://app.acme.co/callback";
const PASSWORD = "a-long-enough-password";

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

const allow = (env: Env, id: string, scopes: string[], extra = "") =>
  env.DB.prepare(`UPDATE clients SET service_scopes = ?${extra} WHERE id = ?`).bind(JSON.stringify(scopes), id).run();

/** A realm with a login client (so continue URLs have a registered origin) and a service client allowed to invite. */
async function setup(options: { allowed?: string[] } = {}) {
  const env = testEnv();
  await api(env, "/api/realms", { method: "POST", body: { name: "acme", displayName: "Acme Corp" } });
  const web = await json<{ secret: string }>(
    await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "web-app", name: "Web app", redirectUris: [REDIRECT] },
    }),
  );
  const svc = await json<{ client: { id: string }; secret: string }>(
    await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "invite-service", name: "Invite service", grantTypes: ["client_credentials"] },
    }),
  );
  await allow(env, svc.client.id, options.allowed ?? ["users:invite"]);
  return { env, svcId: svc.client.id, secret: svc.secret, webSecret: web.secret };
}

async function serviceToken(
  env: Env,
  secret: string,
  scope = "users:invite",
  clientId = "invite-service",
  realm = "acme",
) {
  const res = await tokenReq(env, { grant_type: "client_credentials", scope }, basic(clientId, secret), realm);
  return {
    res,
    token: res.status === 200 ? ((await res.clone().json()) as { access_token: string }).access_token : "",
  };
}

const invite = (env: Env, token: string | null, body: unknown, realm = "acme") =>
  app.request(
    `${ORIGIN}/realms/${realm}/invitations`,
    {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    },
    env,
  );

const tokenOf = (url: string) => url.split("/invite/")[1];
const page = (env: Env, token: string, realm = "acme") =>
  app.request(`${ORIGIN}/realms/${realm}/invite/${token}`, {}, env);
const submit = (env: Env, token: string, form: Record<string, string>, headers: Record<string, string> = {}) =>
  app.request(
    `${ORIGIN}/realms/acme/invite/${token}`,
    { method: "POST", headers: { "content-type": FORM, ...headers }, body: new URLSearchParams(form) },
    env,
  );

const userRow = (env: Env, email: string) =>
  env.DB.prepare(
    "SELECT status, email_verified, last_active_at, (password_hash IS NOT NULL) AS has_password FROM users WHERE email = ?",
  )
    .bind(email)
    .first<{ status: string; email_verified: number; last_active_at: number | null; has_password: number }>();

/** Walks the real sign-in flow for a person and returns what the redirect carried. */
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
  return {
    verifier,
    res: await app.request(
      `${ORIGIN}/realms/acme/oauth/login`,
      {
        method: "POST",
        headers: { "content-type": FORM, cookie: `af_login=${session}` },
        body: new URLSearchParams({ session, email, password }),
      },
      env,
    ),
  };
}

describe("client_credentials grant", () => {
  it("issues a short-lived service token for an allowed scope, with the client as its subject and nothing else", async () => {
    const { env, secret } = await setup();
    const { res, token } = await serviceToken(env, secret);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({ token_type: "Bearer", scope: "users:invite" });
    expect(body.expires_in).toBeLessThanOrEqual(600);
    expect(body.refresh_token).toBeUndefined();
    expect(body.id_token).toBeUndefined();
    const keys = (await json<{ keys: PublicJwk[] }>(await app.request(`${ORIGIN}/realms/acme/oauth/jwks`, {}, env)))
      .keys;
    const verified = await verifyJwt(token, keys[0]);
    expect(verified?.header.typ).toBe("at+jwt");
    expect(verified?.payload).toMatchObject({
      iss: `${ORIGIN}/realms/acme`,
      sub: "invite-service",
      aud: "invite-service",
      client_id: "invite-service",
      scope: "users:invite",
    });
  });

  it("gives nothing to a client that lists the grant but was never allowed a scope (existing clients stay inert)", async () => {
    const { env, secret } = await setup({ allowed: [] });
    const { res } = await serviceToken(env, secret);
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe("invalid_scope");
  });

  it("refuses a missing scope, a scope the client was not allowed, and names outside the fixed list", async () => {
    const { env, secret } = await setup({ allowed: ["users:invite", "admin:everything"] });
    const auth = basic("invite-service", secret);
    expect((await json(await tokenReq(env, { grant_type: "client_credentials" }, auth))).error).toBe("invalid_scope");
    expect((await json(await tokenReq(env, { grant_type: "client_credentials", scope: "openid" }, auth))).error).toBe(
      "invalid_scope",
    );
    // allowed in the database but not a name the server knows: still refused
    expect(
      (await json(await tokenReq(env, { grant_type: "client_credentials", scope: "admin:everything" }, auth))).error,
    ).toBe("invalid_scope");
    expect(
      (await json(await tokenReq(env, { grant_type: "client_credentials", scope: "users:invite users:delete" }, auth)))
        .error,
    ).toBe("invalid_scope");
  });

  it("needs the client's secret, and the grant must be enabled on the client", async () => {
    const { env } = await setup();
    expect(
      (
        await tokenReq(
          env,
          { grant_type: "client_credentials", scope: "users:invite" },
          basic("invite-service", "afs_wrong"),
        )
      ).status,
    ).toBe(401);
    const other = await json<{ secret: string }>(
      await api(env, "/api/realms/acme/clients", {
        method: "POST",
        body: { clientId: "other-app", name: "Other", redirectUris: [REDIRECT] },
      }),
    );
    const res = await tokenReq(
      env,
      { grant_type: "client_credentials", scope: "users:invite" },
      basic("other-app", other.secret),
    );
    expect((await json(res)).error).toBe("unauthorized_client");
  });

  it("never grants a service scope in the master realm: only the admin scope exists there", async () => {
    const { env } = await setup();
    const created = await json<{ client: { id: string }; secret: string }>(
      await api(env, "/api/realms/master/clients", {
        method: "POST",
        body: { clientId: "sneaky", name: "Sneaky", grantTypes: ["client_credentials"] },
      }),
    );
    await allow(env, created.client.id, ["users:invite"]);
    const res = await tokenReq(
      env,
      { grant_type: "client_credentials", scope: "users:invite" },
      basic("sneaky", created.secret),
      "master",
    );
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe("invalid_scope");
  });
});

describe("POST /realms/{realm}/invitations", () => {
  it("requires a valid service token (none, garbage and forged all get the same 401)", async () => {
    const { env } = await setup();
    expect((await invite(env, null, { email: "new@acme.co" })).status).toBe(401);
    expect((await invite(env, "not.a.token", { email: "new@acme.co" })).status).toBe(401);
    expect(
      (await invite(env, `${randomToken(10)}.${randomToken(10)}.${randomToken(10)}`, { email: "new@acme.co" })).status,
    ).toBe(401);
  });

  it("is bound to the realm that issued the token", async () => {
    const { env, secret } = await setup();
    await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
    const { token } = await serviceToken(env, secret);
    expect((await invite(env, token, { email: "x@other.co" }, "other")).status).toBe(401);
    expect((await invite(env, token, { email: "x@acme.co" }, "acme")).status).toBe(200);
    // a service client in another realm cannot invite into acme either
    const created = await json<{ client: { id: string }; secret: string }>(
      await api(env, "/api/realms/other/clients", {
        method: "POST",
        body: { clientId: "invite-service", name: "Their service", grantTypes: ["client_credentials"] },
      }),
    );
    await allow(env, created.client.id, ["users:invite"]);
    const theirs = await serviceToken(env, created.secret, "users:invite", "invite-service", "other");
    expect(theirs.res.status).toBe(200);
    expect((await invite(env, theirs.token, { email: "y@acme.co" }, "acme")).status).toBe(401);
  });

  it("revokes at once when the client is disabled or loses its scope, before the token expires", async () => {
    const { env, secret, svcId } = await setup();
    const { token } = await serviceToken(env, secret);
    expect((await invite(env, token, { email: "a@acme.co" })).status).toBe(200);
    await allow(env, svcId, []);
    expect((await invite(env, token, { email: "b@acme.co" })).status).toBe(401);
    await allow(env, svcId, ["users:invite"], ", status = 'disabled'");
    expect((await invite(env, token, { email: "c@acme.co" })).status).toBe(401);
  });

  it("does not accept a person's access token as a credential", async () => {
    const { env, webSecret: secret } = await setup();
    const user = await json<{ id: string }>(
      await api(env, "/api/realms/acme/users", {
        method: "POST",
        body: { email: "mia@acme.co", status: "active", emailVerified: true },
      }),
    );
    await api(env, `/api/realms/acme/users/${user.id}/password`, { method: "POST", body: { password: PASSWORD } });
    const { verifier, res: login } = await signIn(env, "mia@acme.co", PASSWORD);
    const code = new URL(login.headers.get("location")!).searchParams.get("code")!;
    const tokens = await json<{ access_token: string }>(
      await tokenReq(
        env,
        { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier },
        basic("web-app", secret),
      ),
    );
    expect(tokens.access_token).toBeTruthy();
    expect((await invite(env, tokens.access_token, { email: "z@acme.co" })).status).toBe(401);
  });

  it("creates an invited user and returns a link; asking again replaces the link", async () => {
    const { env, secret } = await setup();
    const { token } = await serviceToken(env, secret);
    const first = await json(await invite(env, token, { email: "  New.Person@Acme.co ", displayName: "New Person" }));
    expect(first.status).toBe("invited");
    expect(first.inviteUrl).toMatch(new RegExp(`^${ORIGIN}/realms/acme/invite/[A-Za-z0-9_-]{43}$`));
    expect(await userRow(env, "new.person@acme.co")).toMatchObject({ status: "invited", has_password: 0 });

    const second = await json(await invite(env, token, { email: "new.person@acme.co" }));
    expect(second.userId).toBe(first.userId);
    expect(second.inviteUrl).not.toBe(first.inviteUrl);
    expect((await page(env, tokenOf(first.inviteUrl))).status).toBe(400); // the older link is dead
    expect((await page(env, tokenOf(second.inviteUrl))).status).toBe(200);
  });

  it("never issues a link for someone who is active, has signed in before, or is disabled", async () => {
    const { env, secret } = await setup();
    const { token } = await serviceToken(env, secret);
    const active = await json<{ id: string }>(
      await api(env, "/api/realms/acme/users", {
        method: "POST",
        body: { email: "active@acme.co", status: "active", emailVerified: true },
      }),
    );
    await api(env, `/api/realms/acme/users/${active.id}/password`, { method: "POST", body: { password: PASSWORD } });
    expect(await json(await invite(env, token, { email: "active@acme.co" }))).toMatchObject({
      status: "active",
      inviteUrl: null,
    });

    await api(env, "/api/realms/acme/users", { method: "POST", body: { email: "former@acme.co", status: "invited" } });
    await env.DB.prepare("UPDATE users SET last_active_at = 1700000000 WHERE email = ?").bind("former@acme.co").run();
    expect(await json(await invite(env, token, { email: "former@acme.co" }))).toMatchObject({
      status: "invited",
      inviteUrl: null,
    });

    await api(env, "/api/realms/acme/users", { method: "POST", body: { email: "off@acme.co", status: "disabled" } });
    const off = await invite(env, token, { email: "off@acme.co" });
    expect(off.status).toBe(409);
    expect((await json(off)).error).toBe("user_disabled");
    expect((await userRow(env, "active@acme.co"))?.has_password).toBe(1); // their password was not touched
  });

  it("validates the request: email, unknown fields, and continue URLs outside the realm's registered apps", async () => {
    const { env, secret } = await setup();
    const { token } = await serviceToken(env, secret);
    expect((await invite(env, token, { email: "not-an-email" })).status).toBe(400);
    expect((await invite(env, token, { email: "a@acme.co", role: "admin" })).status).toBe(400);
    expect((await invite(env, token, { email: "a@acme.co", continueUrl: "https://evil.example/phish" })).status).toBe(
      400,
    );
    expect((await invite(env, token, { email: "a@acme.co", continueUrl: "javascript:alert(1)" })).status).toBe(400);
    expect((await invite(env, token, { email: "a@acme.co", continueUrl: "https://app.acme.co/welcome" })).status).toBe(
      200,
    );
  });
});

describe("the set-password page", () => {
  async function invited(continueUrl?: string) {
    const ctx = await setup();
    const { token } = await serviceToken(ctx.env, ctx.secret);
    const res = await json(
      await invite(ctx.env, token, {
        email: "new@acme.co",
        displayName: "Newbie",
        ...(continueUrl ? { continueUrl } : {}),
      }),
    );
    return { ...ctx, link: tokenOf(res.inviteUrl as string) };
  }

  it("shows the form for a live link, with no caching and nothing sent to other sites", async () => {
    const { env, link } = await invited();
    const res = await page(env, link);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
    expect(await res.text()).toContain("new@acme.co");
  });

  it("answers an unknown token as an expired link, and an unknown realm as not found", async () => {
    const { env, link } = await invited();
    expect((await page(env, randomToken(32))).status).toBe(400);
    expect((await page(env, link, "nope")).status).toBe(404);
  });

  it("sets the password once, activates and verifies the person, and the link then dies", async () => {
    const { env, link } = await invited();
    expect((await submit(env, link, { password: PASSWORD, confirm: PASSWORD })).status).toBe(200);
    expect(await userRow(env, "new@acme.co")).toMatchObject({ status: "active", email_verified: 1, has_password: 1 });
    expect(
      (await submit(env, link, { password: "another-long-password", confirm: "another-long-password" })).status,
    ).toBe(400);
    expect((await page(env, link)).status).toBe(400);
    const { res } = await signIn(env, "new@acme.co", PASSWORD); // and they can really sign in with it
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("code=");
  });

  it("rejects a weak, mismatched or oversized password without spending the link", async () => {
    const { env, link } = await invited();
    expect((await submit(env, link, { password: "short", confirm: "short" })).status).toBe(400);
    expect((await submit(env, link, { password: PASSWORD, confirm: "different-password-123" })).status).toBe(400);
    expect((await submit(env, link, { password: "x".repeat(1025), confirm: "x".repeat(1025) })).status).toBe(400);
    expect((await page(env, link)).status).toBe(200); // still usable
    expect((await submit(env, link, { password: PASSWORD, confirm: PASSWORD })).status).toBe(200);
  });

  it("refuses a form post from another origin", async () => {
    const { env, link } = await invited();
    expect(
      (await submit(env, link, { password: PASSWORD, confirm: PASSWORD }, { origin: "https://evil.example" })).status,
    ).toBe(400);
    expect((await userRow(env, "new@acme.co"))?.status).toBe("invited");
  });

  it("refuses an expired link, and a link whose person was disabled or signed in after it was issued", async () => {
    const a = await invited();
    await a.env.DB.prepare("UPDATE invitations SET expires_at = 1").run();
    expect((await submit(a.env, a.link, { password: PASSWORD, confirm: PASSWORD })).status).toBe(400);

    const b = await invited();
    await b.env.DB.prepare("UPDATE users SET status = 'disabled' WHERE email = 'new@acme.co'").run();
    expect((await submit(b.env, b.link, { password: PASSWORD, confirm: PASSWORD })).status).toBe(400);
    expect((await userRow(b.env, "new@acme.co"))?.status).toBe("disabled");

    const c = await invited();
    await c.env.DB.prepare("UPDATE users SET last_active_at = 1700000000 WHERE email = 'new@acme.co'").run();
    expect((await submit(c.env, c.link, { password: PASSWORD, confirm: PASSWORD })).status).toBe(400);
    expect((await userRow(c.env, "new@acme.co"))?.has_password).toBe(0);
  });

  it("sends the person on to the registered application after setting the password", async () => {
    const { env, link } = await invited("https://app.acme.co/welcome");
    const form = await page(env, link);
    expect(form.headers.get("content-security-policy")).toContain("https://app.acme.co");
    const res = await submit(env, link, { password: PASSWORD, confirm: PASSWORD });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://app.acme.co/welcome");
  });
});
