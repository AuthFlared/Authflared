import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../src/index";
import { generateSigningKey, importSigningKey, signJwt, type NewSigningKey } from "../../src/lib/jwt";
import { randomToken } from "../../src/lib/secret";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const REDIRECT = "https://app.acme.co/callback";
const ISSUER = "https://accounts.example.com";
const CLIENT_ID = "authflared-test";
const CLIENT_SECRET = "super-secret-value-from-the-provider";
const EMAIL = "mia@acme.co";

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
const now = () => Math.floor(Date.now() / 1000);

// --- A fake OpenID Connect provider, answering the Worker's outbound requests -----------------------------------------------
let key: NewSigningKey;
beforeAll(async () => {
  key = await generateSigningKey();
});

type Claims = Record<string, unknown>;
const provider = {
  claims: {} as Claims,
  nonce: "",
  tokenCalls: [] as { auth: string | null; form: URLSearchParams }[],
  failToken: false,
  methods: undefined as string[] | undefined,
};
const defaultClaims = (): Claims => ({
  iss: ISSUER,
  aud: CLIENT_ID,
  sub: "provider-user-1",
  email: EMAIL,
  email_verified: true,
  name: "Mia Provider",
  iat: now(),
  exp: now() + 300,
});

beforeEach(() => {
  provider.claims = {};
  provider.nonce = "";
  provider.tokenCalls = [];
  provider.failToken = false;
  provider.methods = undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      if (url === `${ISSUER}/.well-known/openid-configuration`)
        return reply({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          jwks_uri: `${ISSUER}/jwks`,
          ...(provider.methods ? { token_endpoint_auth_methods_supported: provider.methods } : {}),
        });
      if (url === `${ISSUER}/jwks`) return reply({ keys: [key.publicJwk] });
      if (url === `${ISSUER}/token`) {
        const headers = new Headers(init?.headers);
        provider.tokenCalls.push({ auth: headers.get("authorization"), form: new URLSearchParams(String(init?.body)) });
        if (provider.failToken) return reply({ error: "invalid_grant" }, 400);
        const claims = { ...defaultClaims(), nonce: provider.nonce, ...provider.claims };
        return reply({
          id_token: await signJwt(await importSigningKey(key.privateJwk), key.kid, claims),
          token_type: "Bearer",
        });
      }
      return new Response("not found", { status: 404 });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

// --- The realm -----------------------------------------------------------------------------------------------------------
async function setup(
  options: {
    requireMfa?: boolean;
    allowSignUp?: boolean;
    user?: false | { verified?: boolean; password?: boolean; status?: string };
  } = {},
) {
  const env = testEnv();
  await api(env, "/api/realms", {
    method: "POST",
    body: { name: "acme", displayName: "Acme Corp", requireMfa: options.requireMfa ?? false },
  });
  await api(env, "/api/realms/acme/clients", {
    method: "POST",
    body: { clientId: "web-app", name: "Web app", redirectUris: [REDIRECT] },
  });
  let userId: string | null = null;
  if (options.user !== false) {
    const user = await json<{ id: string }>(
      await api(env, "/api/realms/acme/users", {
        method: "POST",
        body: { email: EMAIL, status: options.user?.status ?? "active", emailVerified: options.user?.verified ?? true },
      }),
    );
    userId = user.id;
    if (options.user?.password)
      await api(env, `/api/realms/acme/users/${user.id}/password`, {
        method: "POST",
        body: { password: "a-long-enough-password" },
      });
  }
  const created = await api(env, "/api/realms/acme/identity-providers", {
    method: "POST",
    body: {
      alias: "google",
      displayName: "Google",
      issuer: ISSUER,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      allowSignUp: options.allowSignUp ?? false,
    },
  });
  expect(created.status).toBe(201);
  return { env, userId, providerId: (await json<{ id: string }>(created)).id };
}

const challenge = async () => {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(randomToken(32))));
  return btoa(String.fromCharCode(...digest))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};
const tokenOf = (res: Response) => /af_login=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1] ?? "";

/** Opens the sign-in page: the cookie, and the page itself. */
async function signInPage(env: Env) {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: "web-app",
    redirect_uri: REDIRECT,
    scope: "openid",
    state: "app-state",
    code_challenge: await challenge(),
    code_challenge_method: "S256",
  });
  const res = await app.request(`${ORIGIN}/realms/acme/oauth/authorize?${query}`, {}, env);
  return { token: tokenOf(res), html: await res.text() };
}
const startPath = "/realms/acme/oauth/idp/login/google";
const get = (env: Env, path: string, token: string | null) =>
  app.request(`${ORIGIN}${path}`, { headers: token ? { cookie: `af_login=${token}` } : {} }, env);

/** Goes to the provider and back. Returns the state the provider was given and the response of the callback. */
async function roundTrip(env: Env, token: string, mutate: (state: string) => string = (state) => state) {
  const start = await get(env, startPath, token);
  expect(start.status).toBe(302);
  const target = new URL(start.headers.get("location")!);
  provider.nonce = target.searchParams.get("nonce")!;
  const state = target.searchParams.get("state")!;
  const callback = await get(
    env,
    `/realms/acme/oauth/idp/callback?code=provider-code&state=${encodeURIComponent(mutate(state))}`,
    token,
  );
  return { start, target, state, callback };
}
const signedIn = (res: Response) => {
  expect(res.status).toBe(302);
  const location = new URL(res.headers.get("location")!);
  expect(location.origin + location.pathname).toBe(REDIRECT);
  return location;
};
const count = async (env: Env, table: string, where = "1=1") =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).first<{ n: number }>())!.n;
const lastLoginFailure = async (env: Env) =>
  (
    await env.DB.prepare(
      "SELECT reason FROM audit_events WHERE type = 'login' AND outcome = 'failure' ORDER BY rowid DESC LIMIT 1",
    ).first<{ reason: string }>()
  )?.reason;

describe("the sign-in page", () => {
  it("shows a branded button for each enabled provider, and none when there are none", async () => {
    const { env } = await setup();
    const { html } = await signInPage(env);
    expect(html).toContain(`href="${startPath}"`);
    expect(html).toContain("Sign in with Google");
    expect(html).toContain("provider-generic"); // example.com is not a known brand
    const plain = testEnv();
    await api(plain, "/api/realms", { method: "POST", body: { name: "acme", displayName: "Acme Corp" } });
    await api(plain, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "web-app", name: "Web app", redirectUris: [REDIRECT] },
    });
    expect((await signInPage(plain)).html).not.toContain("/oauth/idp/login/");
  });

  it("uses the Google button for Google's issuer and omits disabled providers", async () => {
    const { env, providerId } = await setup();
    await env.DB.prepare("UPDATE identity_providers SET issuer = 'https://accounts.google.com' WHERE id = ?")
      .bind(providerId)
      .run();
    const page = (await signInPage(env)).html;
    expect(page).toContain("provider-google");
    expect(page).toContain("#4285F4");
    await api(env, `/api/realms/acme/identity-providers/${providerId}`, {
      method: "PATCH",
      body: { status: "disabled" },
    });
    expect((await signInPage(env)).html).not.toContain("/oauth/idp/login/");
  });
});

describe("signing in through a provider", () => {
  it("signs in a person who has the same verified email, links the account, and sends the application a code", async () => {
    const { env, userId, providerId } = await setup();
    const { token } = await signInPage(env);
    const { target, callback } = await roundTrip(env, token);
    expect(target.origin + target.pathname).toBe(`${ISSUER}/authorize`);
    expect(target.searchParams.get("code_challenge_method")).toBe("S256");
    expect(target.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/realms/acme/oauth/idp/callback`);
    expect(target.searchParams.get("scope")).toBe("openid email profile");
    const location = signedIn(callback);
    expect(location.searchParams.get("code")).toBeTruthy();
    expect(location.searchParams.get("state")).toBe("app-state");
    expect(
      await count(
        env,
        "federated_identities",
        `user_id = '${userId}' AND provider_id = '${providerId}' AND subject = 'provider-user-1'`,
      ),
    ).toBe(1);
    expect(callback.headers.get("set-cookie")).toContain("af_sso");
    // The provider was sent the PKCE verifier and the secret (HTTP Basic is the default when it says nothing).
    expect(provider.tokenCalls[0].form.get("code_verifier")).toBeTruthy();
    expect(provider.tokenCalls[0].auth).toBe(`Basic ${btoa(`${CLIENT_ID}:${encodeURIComponent(CLIENT_SECRET)}`)}`);
  });

  it("uses client_secret_post when the provider only offers that", async () => {
    provider.methods = ["client_secret_post"];
    const { env } = await setup();
    const { callback } = await roundTrip(env, (await signInPage(env)).token);
    signedIn(callback);
    expect(provider.tokenCalls[0].auth).toBeNull();
    expect(provider.tokenCalls[0].form.get("client_secret")).toBe(CLIENT_SECRET);
  });

  it("finds the same person by their link even after their email changed at the provider", async () => {
    const { env, userId } = await setup();
    signedIn((await roundTrip(env, (await signInPage(env)).token)).callback);
    provider.claims = { email: "someone.else@acme.co" };
    const second = await roundTrip(env, (await signInPage(env)).token);
    signedIn(second.callback);
    expect(await count(env, "users", "realm_id IS NOT NULL")).toBe(await count(env, "users")); // no new user
    expect(await count(env, "federated_identities", `user_id = '${userId}'`)).toBe(1);
  });

  it("creates the person when the provider allows sign-up and nobody has the address", async () => {
    const { env } = await setup({ user: false, allowSignUp: true });
    signedIn((await roundTrip(env, (await signInPage(env)).token)).callback);
    const row = await env.DB.prepare("SELECT email, email_verified, status, display_name FROM users WHERE email = ?")
      .bind(EMAIL)
      .first<any>();
    expect(row).toMatchObject({ email: EMAIL, email_verified: 1, status: "active", display_name: "Mia Provider" });
  });

  it("refuses an unknown person when sign-up is off", async () => {
    const { env } = await setup({ user: false });
    const { callback } = await roundTrip(env, (await signInPage(env)).token);
    expect(callback.status).toBe(400);
    expect(await callback.text()).toContain("Sign-in failed");
    expect(await lastLoginFailure(env)).toBe("no_account");
    expect(await count(env, "users", `email = '${EMAIL}'`)).toBe(0);
  });
});

describe("what the provider says is checked", () => {
  const refused = async (claims: Claims, reason: string, setupOptions: Parameters<typeof setup>[0] = {}) => {
    const { env } = await setup(setupOptions);
    provider.claims = claims;
    const { callback } = await roundTrip(env, (await signInPage(env)).token);
    expect(callback.status).toBe(400);
    expect(callback.headers.get("location")).toBeNull();
    expect(await lastLoginFailure(env)).toBe(reason);
    expect(await count(env, "federated_identities")).toBe(0);
    expect(await count(env, "sso_sessions", "realm_id = (SELECT id FROM realms WHERE name = 'acme')")).toBe(0);
  };

  it("an unverified email never links", () => refused({ email_verified: false }, "email_unverified"));
  it('a string "true" is not a verified email', () => refused({ email_verified: "true" }, "email_unverified"));
  it("a missing email is refused", () => refused({ email: undefined }, "email_missing"));
  it("a different audience is refused", () => refused({ aud: "someone-elses-client" }, "id_token_audience"));
  it("a different issuer is refused", () => refused({ iss: "https://evil.example.com" }, "id_token_issuer"));
  it("an expired token is refused", () => refused({ exp: now() - 3600 }, "id_token_expired"));
  it("a token for another sign-in (wrong nonce) is refused", () => refused({ nonce: "not-ours" }, "id_token_nonce"));
  it("an email address that exists but is unconfirmed with a password is not taken over", () =>
    refused({}, "email_not_verified_locally", { user: { verified: false, password: true } }));
  it("a disabled person cannot sign in", () => refused({}, "user_disabled", { user: { status: "disabled" } }));

  it("a token signed by another key is refused", async () => {
    const { env } = await setup();
    const other = await generateSigningKey();
    provider.claims = {};
    vi.mocked(fetch).mockImplementationOnce(async () => new Response("", { status: 500 })); // discovery fails once: also refused
    const first = await get(env, startPath, (await signInPage(env)).token);
    expect(first.status).toBe(503);
    // now a token whose signature does not verify against the published key
    const forged = { ...key, privateJwk: other.privateJwk };
    const saved = key;
    key = { ...saved, privateJwk: forged.privateJwk };
    const { callback } = await roundTrip(env, (await signInPage(env)).token);
    key = saved;
    expect(callback.status).toBe(400);
    expect(await lastLoginFailure(env)).toBe("id_token_signature");
  });

  it("a provider that rejects the code ends the sign-in", async () => {
    const { env } = await setup();
    provider.failToken = true;
    const { callback } = await roundTrip(env, (await signInPage(env)).token);
    expect(callback.status).toBe(400);
    expect(await lastLoginFailure(env)).toBe("token_exchange_failed");
  });
});

describe("the trip to the provider", () => {
  it("is single-use: replaying the callback finds nothing", async () => {
    const { env } = await setup();
    const { token } = await signInPage(env);
    const { state, callback } = await roundTrip(env, token);
    signedIn(callback);
    const replay = await get(env, `/realms/acme/oauth/idp/callback?code=provider-code&state=${state}`, token);
    expect(replay.status).toBe(400);
    expect(await replay.text()).toContain("Sign-in expired");
  });

  it("rejects a wrong state, and one for a different browser", async () => {
    const { env } = await setup();
    const { token } = await signInPage(env);
    const wrong = await roundTrip(env, token, () => "forged-state");
    expect(wrong.callback.status).toBe(400);
    expect(await lastLoginFailure(env)).toBe("idp_state_mismatch");
    const { token: mine } = await signInPage(env);
    const { state } = await roundTrip(env, mine, (s) => s);
    const { token: theirs } = await signInPage(env);
    const stolen = await get(env, `/realms/acme/oauth/idp/callback?code=x&state=${state}`, theirs);
    expect(stolen.status).toBe(400);
    const noCookie = await get(env, `/realms/acme/oauth/idp/callback?code=x&state=${state}`, null);
    expect(noCookie.status).toBe(400);
  });

  it("cannot be started without a sign-in in progress, for a disabled provider, or for an unknown alias", async () => {
    const { env, providerId } = await setup();
    expect((await get(env, startPath, null)).status).toBe(400);
    expect((await get(env, "/realms/acme/oauth/idp/login/nope", (await signInPage(env)).token)).status).toBe(503);
    await api(env, `/api/realms/acme/identity-providers/${providerId}`, {
      method: "PATCH",
      body: { status: "disabled" },
    });
    expect((await get(env, startPath, (await signInPage(env)).token)).status).toBe(503);
  });

  it("is refused when the provider's discovery names a different issuer", async () => {
    const { env } = await setup();
    vi.mocked(fetch).mockImplementationOnce(
      async () => new Response(JSON.stringify({ issuer: "https://other.example.com" }), { status: 200 }),
    );
    const res = await get(env, startPath, (await signInPage(env)).token);
    expect(res.status).toBe(503);
    expect(await lastLoginFailure(env)).toBe("issuer_mismatch");
  });
});

describe("second step", () => {
  it("a realm that requires a second factor still asks for one", async () => {
    const { env } = await setup({ requireMfa: true });
    const { callback } = await roundTrip(env, (await signInPage(env)).token);
    expect(callback.status).toBe(200);
    expect(callback.headers.get("location")).toBeNull();
    expect(await callback.text()).toContain("Set up verification");
    expect(await count(env, "sso_sessions", "realm_id = (SELECT id FROM realms WHERE name = 'acme')")).toBe(0);
  });
});

describe("the admin API", () => {
  it("never returns the client secret, and stores it sealed", async () => {
    const { env, providerId } = await setup();
    const body = await (await api(env, `/api/realms/acme/identity-providers/${providerId}`)).text();
    const list = await (await api(env, "/api/realms/acme/identity-providers")).text();
    for (const text of [body, list]) {
      expect(text).not.toContain(CLIENT_SECRET);
      expect(text).toContain('"hasClientSecret":true');
    }
    expect(JSON.parse(body).redirectUri).toBe("http://localhost/realms/acme/oauth/idp/callback");
    const row = await env.DB.prepare(
      "SELECT client_secret_ciphertext, client_secret_iv FROM identity_providers",
    ).first<any>();
    expect(row.client_secret_ciphertext).not.toContain(CLIENT_SECRET);
    expect(row.client_secret_iv.length).toBeGreaterThan(0);
  });

  it("refuses an unusable issuer, a duplicate alias, and the master realm", async () => {
    const { env } = await setup();
    const base = { alias: "other", displayName: "Other", clientId: "c", clientSecret: "s" };
    for (const issuer of [
      "http://accounts.example.com",
      "https://localhost",
      "https://10.0.0.5",
      "https://user:pw@accounts.example.com",
      "https://accounts.example.com/?x=1",
    ])
      expect(
        (await api(env, "/api/realms/acme/identity-providers", { method: "POST", body: { ...base, issuer } })).status,
      ).toBe(422);
    const dupe = await api(env, "/api/realms/acme/identity-providers", {
      method: "POST",
      body: { ...base, alias: "google", issuer: ISSUER },
    });
    expect(dupe.status).toBe(409);
    const master = await api(env, "/api/realms/master/identity-providers", {
      method: "POST",
      body: { ...base, issuer: ISSUER },
    });
    expect(master.status).toBe(503);
  });

  it("will not point a stored secret at a new issuer or client id without a new secret", async () => {
    const { env, providerId } = await setup();
    const path = `/api/realms/acme/identity-providers/${providerId}`;
    expect((await api(env, path, { method: "PATCH", body: { issuer: "https://elsewhere.example.com" } })).status).toBe(
      422,
    );
    expect((await api(env, path, { method: "PATCH", body: { clientId: "new-id" } })).status).toBe(422);
    expect(
      (
        await api(env, path, {
          method: "PATCH",
          body: { issuer: "https://elsewhere.example.com", clientSecret: "new" },
        })
      ).status,
    ).toBe(200);
    expect((await api(env, path, { method: "PATCH", body: { displayName: "Renamed" } })).status).toBe(200);
  });

  it("is isolated per realm and removing a provider removes its links but not people", async () => {
    const { env, providerId, userId } = await setup();
    signedIn((await roundTrip(env, (await signInPage(env)).token)).callback);
    await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
    expect((await json(await api(env, "/api/realms/other/identity-providers"))).total).toBe(0);
    expect((await api(env, `/api/realms/other/identity-providers/${providerId}`)).status).toBe(404);
    expect((await json(await api(env, `/api/realms/acme/identity-providers`))).providers[0].linkedUsers).toBe(1);
    expect((await api(env, `/api/realms/acme/identity-providers/${providerId}`, { method: "DELETE" })).status).toBe(
      204,
    );
    expect(await count(env, "federated_identities")).toBe(0);
    expect((await api(env, `/api/realms/acme/users/${userId}`)).status).toBe(200);
  });
});
