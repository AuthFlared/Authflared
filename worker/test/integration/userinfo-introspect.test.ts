import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { randomToken } from "../../src/lib/secret";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const REDIRECT = "https://app.acme.co/callback";
const PASSWORD = "a-long-enough-password";
const FORM = "application/x-www-form-urlencoded";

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
const challengeOf = async (verifier: string) =>
  btoa(
    String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** A realm with a confidential client, a public client, a service client, and one user who can sign in. */
async function setup() {
  const env = testEnv();
  await api(env, "/api/realms", { method: "POST", body: { name: "acme", displayName: "Acme Corp" } });
  await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
  const web = await json<{ client: { id: string }; secret: string }>(
    await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "web-app", name: "Web app", redirectUris: [REDIRECT] },
    }),
  );
  const second = await json<{ secret: string }>(
    await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "other-app", name: "Other app", redirectUris: [REDIRECT] },
    }),
  );
  await api(env, "/api/realms/acme/clients", {
    method: "POST",
    body: { clientId: "cli-app", name: "CLI", type: "public", redirectUris: ["http://localhost:8765/callback"] },
  });
  const service = await json<{ client: { id: string }; secret: string }>(
    await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "svc", name: "Service", grantTypes: ["client_credentials"] },
    }),
  );
  await env.DB.prepare("UPDATE clients SET service_scopes = ? WHERE id = ?")
    .bind(JSON.stringify(["users:invite"]), service.client.id)
    .run();
  const user = await json<{ id: string }>(
    await api(env, "/api/realms/acme/users", {
      method: "POST",
      body: { email: "mia@acme.co", displayName: "Mia Chen", status: "active", emailVerified: true },
    }),
  );
  await api(env, `/api/realms/acme/users/${user.id}/password`, { method: "POST", body: { password: PASSWORD } });
  return { env, secret: web.secret, otherSecret: second.secret, serviceSecret: service.secret, userId: user.id };
}

async function getCode(env: Env, scope: string, clientId = "web-app") {
  const verifier = randomToken(32);
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope,
    state: "xyz",
    code_challenge: await challengeOf(verifier),
    code_challenge_method: "S256",
  });
  const page = await app.request(`${ORIGIN}/realms/acme/oauth/authorize?${query}`, {}, env);
  const session = /af_login=([^;]+)/.exec(page.headers.get("set-cookie") ?? "")?.[1] ?? "";
  const login = await app.request(
    `${ORIGIN}/realms/acme/oauth/login`,
    {
      method: "POST",
      headers: { "content-type": FORM, cookie: `af_login=${session}` },
      body: new URLSearchParams({ session, email: "mia@acme.co", password: PASSWORD }),
    },
    env,
  );
  return { code: new URL(login.headers.get("location")!).searchParams.get("code")!, verifier };
}

type Tokens = { access_token: string; refresh_token: string; id_token: string };

async function signIn(env: Env, secret: string, scope = "openid profile email offline_access", clientId = "web-app") {
  const { code, verifier } = await getCode(env, scope, clientId);
  const res = await app.request(
    `${ORIGIN}/realms/acme/oauth/token`,
    {
      method: "POST",
      headers: { "content-type": FORM, authorization: basic(clientId, secret) },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
      }),
    },
    env,
  );
  return json<Tokens>(res);
}

const userinfo = (env: Env, token: string | null, init: { method?: string; realm?: string } = {}) =>
  app.request(
    `${ORIGIN}/realms/${init.realm ?? "acme"}/oauth/userinfo`,
    { method: init.method ?? "GET", headers: token ? { authorization: `Bearer ${token}` } : {} },
    env,
  );

const introspect = (env: Env, body: Record<string, string>, authorization?: string, realm = "acme") =>
  app.request(
    `${ORIGIN}/realms/${realm}/oauth/introspect`,
    {
      method: "POST",
      headers: { "content-type": FORM, ...(authorization ? { authorization } : {}) },
      body: new URLSearchParams(body),
    },
    env,
  );

const revoke = (env: Env, secret: string, token: string) =>
  app.request(
    `${ORIGIN}/realms/acme/oauth/revoke`,
    {
      method: "POST",
      headers: { "content-type": FORM, authorization: basic("web-app", secret) },
      body: new URLSearchParams({ token }),
    },
    env,
  );

describe("GET|POST /oauth/userinfo", () => {
  it("returns the claims the scopes allow, for GET and for POST", async () => {
    const { env, secret, userId } = await setup();
    const { access_token } = await signIn(env, secret);
    for (const method of ["GET", "POST"]) {
      const res = await userinfo(env, access_token, { method });
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await json(res)).toEqual({
        sub: userId,
        name: "Mia Chen",
        email: "mia@acme.co",
        email_verified: true,
        updated_at: expect.any(Number),
      });
    }
  });

  it("takes the token from the form body of a POST too, but only once and never from the address", async () => {
    const { env, secret, userId } = await setup();
    const { access_token } = await signIn(env, secret, "openid");
    const send = (path: string, init: RequestInit) =>
      app.request(`${ORIGIN}/realms/acme/oauth/userinfo${path}`, init, env);
    const body = new URLSearchParams({ access_token });
    const res = await send("", { method: "POST", body });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ sub: userId });
    const both = await send("", { method: "POST", body, headers: { authorization: `Bearer ${access_token}` } });
    expect(both.status).toBe(400);
    const twice = new URLSearchParams([...body, ...body]);
    expect((await send("", { method: "POST", body: twice })).status).toBe(400);
    expect((await send("", { method: "POST", body: new URLSearchParams({ access_token: "nope" }) })).status).toBe(401);
    expect((await send(`?${body}`, {})).status).toBe(401);
  });

  it("leaves out what the scope did not ask for", async () => {
    const { env, secret, userId } = await setup();
    const { access_token } = await signIn(env, secret, "openid");
    expect(await json(await userinfo(env, access_token))).toEqual({ sub: userId });
    const profile = await signIn(env, secret, "openid profile");
    expect(await json(await userinfo(env, profile.access_token))).toEqual({
      sub: userId,
      name: "Mia Chen",
      updated_at: expect.any(Number),
    });
  });

  it("answers the subject the ID token names", async () => {
    const { env, secret } = await setup();
    const tokens = await signIn(env, secret);
    const idSub = JSON.parse(atob(tokens.id_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub;
    expect((await json(await userinfo(env, tokens.access_token))).sub).toBe(idSub);
  });

  it("refuses a request with no token, with a challenge that carries no error", async () => {
    const { env } = await setup();
    const res = await userinfo(env, null);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
  });

  it("refuses garbage, a tampered token, and a refresh token", async () => {
    const { env, secret } = await setup();
    const tokens = await signIn(env, secret);
    const [h, p, s] = tokens.access_token.split(".");
    for (const bad of ["nonsense", `${h}.${p}.${s.slice(0, -4)}AAAA`, tokens.refresh_token, tokens.id_token]) {
      const res = await userinfo(env, bad);
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toBe('Bearer error="invalid_token"');
    }
  });

  it("is forbidden for a token that was not issued with the openid scope", async () => {
    const { env } = await setup();
    const plain = await json<{ secret: string }>(
      await api(env, "/api/realms/acme/clients", {
        method: "POST",
        body: { clientId: "plain-oauth", name: "Plain OAuth", protocol: "oauth2", redirectUris: [REDIRECT] },
      }),
    );
    const { access_token } = await signIn(env, plain.secret, "profile", "plain-oauth");
    const res = await userinfo(env, access_token);
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate")).toContain("insufficient_scope");
  });

  it("stops working when the sign-in is logged out, when the user is disabled, and in another realm", async () => {
    const { env, secret, userId } = await setup();
    const { access_token } = await signIn(env, secret);
    expect((await userinfo(env, access_token, { realm: "other" })).status).toBe(401);
    expect((await userinfo(env, access_token)).status).toBe(200);

    await api(env, `/api/realms/acme/users/${userId}`, { method: "PATCH", body: { status: "disabled" } });
    expect((await userinfo(env, access_token)).status).toBe(401);
    await api(env, `/api/realms/acme/users/${userId}`, { method: "PATCH", body: { status: "active" } });
    expect((await userinfo(env, access_token)).status).toBe(401); // the old sign-in ended with the account

    const fresh = await signIn(env, secret);
    expect((await userinfo(env, fresh.access_token)).status).toBe(200);
    expect((await revoke(env, secret, fresh.refresh_token)).status).toBe(200);
    expect((await userinfo(env, fresh.access_token)).status).toBe(401);
  });

  it("stops working when the client is disabled", async () => {
    const { env, secret } = await setup();
    const { access_token } = await signIn(env, secret);
    await env.DB.prepare("UPDATE clients SET status = 'disabled' WHERE client_id = 'web-app'").run();
    expect((await userinfo(env, access_token)).status).toBe(401);
  });

  it("does not describe a service client's token, which has no person", async () => {
    const { env, serviceSecret } = await setup();
    const res = await app.request(
      `${ORIGIN}/realms/acme/oauth/token`,
      {
        method: "POST",
        headers: { "content-type": FORM, authorization: basic("svc", serviceSecret) },
        body: new URLSearchParams({ grant_type: "client_credentials", scope: "users:invite" }),
      },
      env,
    );
    const { access_token } = await json(res);
    expect((await userinfo(env, access_token)).status).toBe(401);
  });

  it("answers the browser preflight for a cross-origin call", async () => {
    const { env } = await setup();
    const res = await app.request(`${ORIGIN}/realms/acme/oauth/userinfo`, { method: "OPTIONS" }, env);
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-headers")).toContain("Authorization");
  });
});

describe("POST /oauth/introspect", () => {
  it("describes a live access token to the client it was issued to", async () => {
    const { env, secret, userId } = await setup();
    const { access_token } = await signIn(env, secret);
    const res = await introspect(env, { token: access_token }, basic("web-app", secret));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await json(res)).toMatchObject({
      active: true,
      scope: "openid profile email offline_access",
      client_id: "web-app",
      username: "mia@acme.co",
      token_type: "Bearer",
      sub: userId,
      aud: "web-app",
      iss: `${ORIGIN}/realms/acme`,
    });
  });

  it("describes a live refresh token, and none once it has been rotated", async () => {
    const { env, secret } = await setup();
    const { refresh_token } = await signIn(env, secret);
    const live = await json(await introspect(env, { token: refresh_token }, basic("web-app", secret)));
    expect(live).toMatchObject({ active: true, client_id: "web-app", username: "mia@acme.co" });
    expect(live.token_type).toBeUndefined();

    const refreshed = await app.request(
      `${ORIGIN}/realms/acme/oauth/token`,
      {
        method: "POST",
        headers: { "content-type": FORM, authorization: basic("web-app", secret) },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token }),
      },
      env,
    );
    const next = await json<Tokens>(refreshed);
    expect(await json(await introspect(env, { token: refresh_token }, basic("web-app", secret)))).toEqual({
      active: false,
    });
    expect((await json(await introspect(env, { token: next.refresh_token }, basic("web-app", secret)))).active).toBe(
      true,
    );
  });

  it("reports a revoked sign-in as inactive, for the access token and the refresh token alike", async () => {
    const { env, secret } = await setup();
    const { access_token, refresh_token } = await signIn(env, secret);
    await revoke(env, secret, refresh_token);
    for (const token of [access_token, refresh_token])
      expect(await json(await introspect(env, { token }, basic("web-app", secret)))).toEqual({ active: false });
  });

  it("reports a disabled user's tokens as inactive", async () => {
    const { env, secret, userId } = await setup();
    const { access_token, refresh_token } = await signIn(env, secret);
    await api(env, `/api/realms/acme/users/${userId}`, { method: "PATCH", body: { status: "disabled" } });
    for (const token of [access_token, refresh_token])
      expect((await json(await introspect(env, { token }, basic("web-app", secret)))).active).toBe(false);
  });

  it("answers only about the caller's own tokens, and says nothing more for anyone else's", async () => {
    const { env, secret, otherSecret } = await setup();
    const { access_token, refresh_token } = await signIn(env, secret);
    for (const token of [access_token, refresh_token])
      expect(await json(await introspect(env, { token }, basic("other-app", otherSecret)))).toEqual({ active: false });
  });

  it("answers inactive for junk, a tampered token, an ID token and a token from another realm", async () => {
    const { env, secret } = await setup();
    const { access_token, id_token } = await signIn(env, secret);
    const [h, p, s] = access_token.split(".");
    for (const token of ["nonsense", "a.b.c", `${h}.${p}.${s.slice(0, -4)}AAAA`, id_token])
      expect(await json(await introspect(env, { token }, basic("web-app", secret)))).toEqual({ active: false });
    expect(await json(await introspect(env, { token: access_token }, basic("web-app", secret), "other"))).toMatchObject(
      {
        error: "invalid_client",
      },
    );
  });

  it("answers inactive for an expired token", async () => {
    const { env, secret } = await setup();
    const { access_token } = await signIn(env, secret);
    const realTime = Date.now;
    try {
      Date.now = () => realTime() + 24 * 60 * 60 * 1000;
      expect(await json(await introspect(env, { token: access_token }, basic("web-app", secret)))).toEqual({
        active: false,
      });
    } finally {
      Date.now = realTime;
    }
  });

  it("describes a service client's own token, and drops it when the scope is taken away", async () => {
    const { env, serviceSecret } = await setup();
    const res = await app.request(
      `${ORIGIN}/realms/acme/oauth/token`,
      {
        method: "POST",
        headers: { "content-type": FORM, authorization: basic("svc", serviceSecret) },
        body: new URLSearchParams({ grant_type: "client_credentials", scope: "users:invite" }),
      },
      env,
    );
    const { access_token } = await json(res);
    const live = await json(await introspect(env, { token: access_token }, basic("svc", serviceSecret)));
    expect(live).toMatchObject({ active: true, client_id: "svc", sub: "svc", scope: "users:invite" });
    expect(live.username).toBeUndefined();

    await env.DB.prepare("UPDATE clients SET service_scopes = '[]' WHERE client_id = 'svc'").run();
    expect((await json(await introspect(env, { token: access_token }, basic("svc", serviceSecret)))).active).toBe(
      false,
    );
  });

  it("needs the client to authenticate, and a confidential one", async () => {
    const { env, secret } = await setup();
    const { access_token } = await signIn(env, secret);
    expect((await introspect(env, { token: access_token })).status).toBe(401);
    expect((await introspect(env, { token: access_token }, basic("web-app", "wrong"))).status).toBe(401);
    // A public client has no secret to prove who it is.
    const publicRes = await introspect(env, { token: access_token, client_id: "cli-app" });
    expect(publicRes.status).toBe(401);
    expect((await json(publicRes)).error).toBe("invalid_client");
  });

  it("requires a token and a form body", async () => {
    const { env, secret } = await setup();
    const missing = await introspect(env, {}, basic("web-app", secret));
    expect(missing.status).toBe(400);
    const wrongType = await app.request(
      `${ORIGIN}/realms/acme/oauth/introspect`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: basic("web-app", secret) },
        body: JSON.stringify({ token: "x" }),
      },
      env,
    );
    expect(wrongType.status).toBe(400);
  });

  it("logs a refused caller, and never the token", async () => {
    const { env, secret } = await setup();
    const { access_token } = await signIn(env, secret);
    await introspect(env, { token: access_token }, basic("web-app", "wrong"));
    const rows = await env.DB.prepare("SELECT * FROM audit_events WHERE type = 'introspect'").all();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({ outcome: "failure", client_id: "web-app" });
    expect(JSON.stringify(rows.results)).not.toContain(access_token);
  });
});

describe("discovery", () => {
  it("advertises both endpoints and how to authenticate to introspection", async () => {
    const { env } = await setup();
    const doc = await json(await app.request(`${ORIGIN}/realms/acme/.well-known/openid-configuration`, {}, env));
    expect(doc.userinfo_endpoint).toBe(`${ORIGIN}/realms/acme/oauth/userinfo`);
    expect(doc.introspection_endpoint).toBe(`${ORIGIN}/realms/acme/oauth/introspect`);
    expect(doc.introspection_endpoint_auth_methods_supported).toEqual(["client_secret_basic", "client_secret_post"]);
  });
});
