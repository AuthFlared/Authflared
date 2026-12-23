import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { randomToken, sha256Hex } from "../../src/lib/secret";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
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

const pkce = async () => {
  const verifier = randomToken(32);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return {
    verifier,
    challenge: btoa(String.fromCharCode(...digest))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, ""),
  };
};

type Setup = {
  realm?: object;
  client?: object;
  user?: { email?: string; status?: "active" | "invited" | "disabled"; password?: string | null };
};

/** A realm with one client and one user who can sign in. */
async function setup(options: Setup = {}) {
  const env = testEnv();
  await api(env, "/api/realms", { method: "POST", body: { name: "acme", displayName: "Acme Corp", ...options.realm } });
  const { client } = await json<{ client: { id: string } }>(
    await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "web-app", name: "Web app", redirectUris: [REDIRECT], ...options.client },
    }),
  );
  const email = options.user?.email ?? "mia@acme.co";
  const user = await json<{ id: string }>(
    await api(env, "/api/realms/acme/users", {
      method: "POST",
      body: { email, status: options.user?.status ?? "active" },
    }),
  );
  if (options.user?.password !== null)
    await api(env, `/api/realms/acme/users/${user.id}/password`, {
      method: "POST",
      body: { password: options.user?.password ?? PASSWORD },
    });
  return { env, client, user, email };
}

const authorizeUrl = async (params: Record<string, string | undefined> = {}, realm = "acme") => {
  const { challenge } = await pkce();
  const merged: Record<string, string | undefined> = {
    response_type: "code",
    client_id: "web-app",
    redirect_uri: REDIRECT,
    scope: "openid profile",
    state: "xyz",
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...params,
  };
  const query = new URLSearchParams(
    Object.entries(merged).filter(([, value]) => value !== undefined) as [string, string][],
  );
  return `${ORIGIN}/realms/${realm}/oauth/authorize?${query}`;
};
const authorize = (env: Env, url: string) => app.request(url, {}, env);
const tokenOf = (res: Response) => /af_login=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1] ?? "";

const login = (
  env: Env,
  fields: Record<string, string>,
  options: { cookie?: string | null; origin?: string; realm?: string } = {},
) =>
  app.request(
    `${ORIGIN}/realms/${options.realm ?? "acme"}/oauth/login`,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...(options.cookie === null ? {} : { cookie: `af_login=${options.cookie ?? fields.session}` }),
        ...(options.origin ? { origin: options.origin } : {}),
      },
      body: new URLSearchParams(fields),
    },
    env,
  );

/** Opens the sign-in page and returns what the browser would hold. */
async function open(env: Env, params: Record<string, string | undefined> = {}) {
  const res = await authorize(env, await authorizeUrl(params));
  return { res, token: tokenOf(res) };
}

const location = (res: Response) => new URL(res.headers.get("location")!);

const requestObject = (payload: object, header: object = { alg: "none" }, signature = "") =>
  [header, payload]
    .map((part) => btoa(JSON.stringify(part)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""))
    .join(".") + `.${signature}`;

describe("GET /oauth/authorize", () => {
  it("shows a branded sign-in page for a valid request, and remembers the request server-side", async () => {
    const { env } = await setup({ realm: { displayName: "Acme Corp", accentColor: "#336699" } });
    const { res, token } = await open(env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const page = await res.text();
    expect(page).toContain("Acme Corp");
    expect(page).toContain("continue to <strong>Web app</strong>");
    expect(page).toContain('action="/realms/acme/oauth/login"');
    expect(page).toContain(`name="session" value="${token}"`);
    expect(page).toContain("--accent:#336699");
    expect(token).toHaveLength(43);

    const row = await env.DB.prepare(
      "SELECT id, redirect_uri, state, scope, code_challenge_method FROM login_sessions",
    ).first<Record<string, string>>();
    expect(row).toMatchObject({
      id: await sha256Hex(token),
      redirect_uri: REDIRECT,
      state: "xyz",
      scope: "openid profile",
      code_challenge_method: "S256",
    });
  });

  it("sets a session cookie that cannot be read by scripts and is limited to this realm's sign-in path", async () => {
    const { env } = await setup();
    const cookie = (await authorize(env, await authorizeUrl())).headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/realms/acme/oauth");
    expect(cookie).toContain("Max-Age=600");
    expect(cookie).not.toContain("Secure"); // plain http in this test
    const secure = (await app.request((await authorizeUrl()).replace("http:", "https:"), {}, env)).headers.get(
      "set-cookie",
    )!;
    expect(secure).toContain("Secure");
  });

  it("sends strict security headers", async () => {
    const { env } = await setup();
    const res = await authorize(env, await authorizeUrl());
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toMatch(/style-src 'nonce-[^']+'/);
    expect(csp).toContain("form-action 'self' https://app.acme.co");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/unsafe/);
    expect(csp).toMatch(/script-src 'sha256-[^' ]+'(;|$)/); // only the submit-once script, by hash
    // The submit-once guard: a second post while the first is redirecting would cancel it and land on "Sign-in expired".
    const body = await res.text();
    expect(body).toContain('<script>(function(){var sent=false;document.addEventListener("submit"');
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
    // The nonce in the header is the one on the page's <style>.
    expect(body).toContain(`<style nonce="${/nonce-([^']+)/.exec(csp)![1]}">`);
  });

  it("uses a fresh nonce and session token for every request", async () => {
    const { env } = await setup();
    const url = await authorizeUrl();
    const [one, two] = await Promise.all([authorize(env, url), authorize(env, url)]);
    expect(tokenOf(one)).not.toBe(tokenOf(two));
    expect(one.headers.get("content-security-policy")).not.toBe(two.headers.get("content-security-policy"));
  });

  it("pre-fills the email from login_hint", async () => {
    const { env } = await setup();
    const page = await (await authorize(env, await authorizeUrl({ login_hint: "mia@acme.co" }))).text();
    expect(page).toContain('value="mia@acme.co"');
  });

  describe("requests it must show to the person, never redirect", () => {
    it.each([
      ["a client that does not exist", { client_id: "nope" }],
      ["a missing client_id", { client_id: undefined }],
      ["a redirect URI that is not registered", { redirect_uri: "https://evil.example/callback" }],
      ["a redirect URI that only starts with a registered one", { redirect_uri: `${REDIRECT}/extra` }],
      ["a redirect URI that differs only by a query string", { redirect_uri: `${REDIRECT}?next=/admin` }],
      ["a redirect URI that differs only by case", { redirect_uri: "https://APP.acme.co/callback" }],
      ["a missing redirect URI", { redirect_uri: undefined }],
    ])("%s", async (_label, params) => {
      const { env } = await setup();
      const res = await authorize(env, await authorizeUrl(params));
      expect(res.status).toBe(400);
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(await res.text()).not.toContain("<form");
      expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM login_sessions").first<{ n: number }>())?.n).toBe(0);
    });

    it("a disabled client", async () => {
      const { env, client } = await setup();
      await api(env, `/api/realms/acme/clients/${client.id}`, { method: "PATCH", body: { status: "disabled" } });
      expect((await authorize(env, await authorizeUrl())).status).toBe(400);
    });

    it("a client that cannot use the authorization code grant", async () => {
      const { env } = await setup({ client: { grantTypes: ["client_credentials"], redirectUris: [] } });
      const res = await authorize(env, await authorizeUrl({ redirect_uri: REDIRECT }));
      expect(res.status).toBe(400);
    });

    it("a disabled realm", async () => {
      const { env } = await setup();
      await api(env, "/api/realms/acme", { method: "PATCH", body: { status: "disabled" } });
      const res = await authorize(env, await authorizeUrl());
      expect(res.status).toBe(403);
      expect(await res.text()).toContain("disabled");
    });

    it("a realm that does not exist", async () => {
      const { env } = await setup();
      const res = await authorize(env, await authorizeUrl({}, "nope"));
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("text/html");
    });

    it("another realm's client", async () => {
      const { env } = await setup();
      await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
      expect((await authorize(env, await authorizeUrl({}, "other"))).status).toBe(400);
    });
  });

  describe("requests it sends back to the client as an OAuth error", () => {
    const rejected = async (params: Record<string, string | undefined>, setupOptions: Setup = {}) => {
      const { env } = await setup(setupOptions);
      const res = await authorize(env, await authorizeUrl(params));
      expect(res.status).toBe(302);
      const target = location(res);
      expect(`${target.origin}${target.pathname}`).toBe(REDIRECT);
      expect(target.searchParams.get("state")).toBe(
        params.state === undefined && "state" in params ? null : (params.state ?? "xyz"),
      );
      expect(target.searchParams.get("iss")).toBe(`${ORIGIN}/realms/acme`);
      expect(res.headers.get("set-cookie")).toBeNull();
      expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM login_sessions").first<{ n: number }>())?.n).toBe(0);
      return target.searchParams;
    };

    it("an unsupported response_type", async () => {
      expect((await rejected({ response_type: "token" })).get("error")).toBe("unsupported_response_type");
    });

    it("a missing PKCE challenge when the client requires it", async () => {
      expect((await rejected({ code_challenge: undefined, code_challenge_method: undefined })).get("error")).toBe(
        "invalid_request",
      );
    });

    it("a missing PKCE challenge from a public client, even if it somehow did not require it", async () => {
      const params = await rejected(
        { code_challenge: undefined, code_challenge_method: undefined },
        { client: { type: "public" } },
      );
      expect(params.get("error_description")).toContain("PKCE");
    });

    it("the plain PKCE method, and a challenge with no method", async () => {
      const { challenge } = await pkce();
      expect((await rejected({ code_challenge: challenge, code_challenge_method: "plain" })).get("error")).toBe(
        "invalid_request",
      );
      expect((await rejected({ code_challenge: challenge, code_challenge_method: undefined })).get("error")).toBe(
        "invalid_request",
      );
    });

    it("a malformed challenge", async () => {
      expect((await rejected({ code_challenge: "too short" })).get("error")).toBe("invalid_request");
    });

    it("an OpenID Connect request without the openid scope", async () => {
      expect((await rejected({ scope: "profile email" })).get("error")).toBe("invalid_scope");
      expect((await rejected({ scope: undefined })).get("error")).toBe("invalid_scope");
    });

    it("a malformed scope", async () => {
      expect((await rejected({ scope: 'openid "quoted"' })).get("error")).toBe("invalid_scope");
      expect((await rejected({ scope: `openid ${"x".repeat(600)}` })).get("error")).toBe("invalid_scope");
    });

    it("keeps the state it was given on the error redirect", async () => {
      expect((await rejected({ response_type: "token", state: "abc 123" })).get("state")).toBe("abc 123");
    });
  });

  it("accepts the request by POST, and continues it as the same request by GET", async () => {
    const { env } = await setup();
    const url = new URL(await authorizeUrl({ login_hint: "mia@acme.co" }));
    const res = await app.request(
      `${url.origin}${url.pathname}`,
      { method: "POST", body: url.searchParams, headers: { origin: "https://app.acme.co" } },
      env,
    );
    expect(res.status).toBe(303);
    const next = new URL(res.headers.get("location")!, ORIGIN);
    expect(next.pathname).toBe(url.pathname);
    expect(Object.fromEntries(next.searchParams)).toEqual(Object.fromEntries(url.searchParams));
    expect((await authorize(env, next.toString())).status).toBe(200);
  });

  it("refuses request_uri and unusable request objects instead of ignoring them, but never before the redirect address is proven", async () => {
    const { env } = await setup();
    const cases: [string, string, string][] = [
      ["request_uri", "https://app.acme.co/request.jwt", "request_uri_not_supported"],
      ["request", "https://app.acme.co/request.jwt", "invalid_request_object"],
      ["request", requestObject({ scope: "openid" }, { alg: "RS256" }, "c2ln"), "invalid_request_object"],
      ["request", requestObject({ scope: "openid" }, { alg: "none" }, "c2ln"), "invalid_request_object"],
      ["request", requestObject({ client_id: "another-app" }), "invalid_request_object"],
      ["request", requestObject({ response_type: "token" }), "invalid_request_object"],
      ["request", requestObject({ request_uri: "https://app.acme.co/x" }), "invalid_request_object"],
    ];
    for (const [name, value, error] of cases) {
      const { res } = await open(env, { [name]: value });
      expect(res.status).toBe(302);
      expect(location(res).searchParams.get("error")).toBe(error);
      expect(location(res).searchParams.get("state")).toBe("xyz");
      const wrong = await open(env, { [name]: value, redirect_uri: "https://evil.example/callback" });
      expect(wrong.res.status).toBe(400);
    }
  });

  it("uses what an unsigned request object says over the address, and checks it just the same", async () => {
    const { env } = await setup();
    // The registered address inside wins over a wrong one outside.
    const good = await open(env, {
      redirect_uri: "https://evil.example/callback",
      request: requestObject({ redirect_uri: "https://app.acme.co/callback", max_age: 60 }),
    });
    expect(good.res.status).toBe(200);
    // An unregistered address inside is refused on the page, never redirected to.
    const bad = await open(env, { request: requestObject({ redirect_uri: "https://evil.example/callback" }) });
    expect(bad.res.status).toBe(400);
    expect(bad.res.headers.get("location")).toBeNull();
    // PKCE cannot be switched off from inside.
    const plain = await open(env, { request: requestObject({ code_challenge_method: "plain", state: "inner" }) });
    expect(location(plain.res).searchParams.get("error")).toBe("invalid_request");
    expect(location(plain.res).searchParams.get("state")).toBe("inner");
  });

  it("refuses a malformed claims parameter, and one that insists on a person or a sign-in method", async () => {
    const { env } = await setup();
    for (const claims of [
      "nope",
      "[]",
      '{"userinfo":[]}',
      '{"userinfo":{"name":true}}',
      '{"id_token":{"sub":{"value":"someone"}}}',
      '{"id_token":{"acr":{"essential":true,"values":["x"]}}}',
    ]) {
      const { res } = await open(env, { claims });
      expect(res.status, claims).toBe(302);
      expect(location(res).searchParams.get("error"), claims).toBe("invalid_request");
    }
    expect((await open(env, { claims: '{"userinfo":{"unknown":null}}' })).res.status).toBe(200);
  });

  it("lets a plain OAuth 2.0 client omit the openid scope, and omit PKCE when it does not require it", async () => {
    const { env } = await setup({ client: { protocol: "oauth2", requirePkce: false } });
    const res = await authorize(
      env,
      await authorizeUrl({ scope: undefined, code_challenge: undefined, code_challenge_method: undefined }),
    );
    expect(res.status).toBe(200);
  });

  it("accepts a localhost redirect registered over http", async () => {
    const local = "http://localhost:3000/callback";
    const { env } = await setup({ client: { redirectUris: [local] } });
    const res = await authorize(env, await authorizeUrl({ redirect_uri: local }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("form-action 'self' http://localhost:3000");
  });

  it("escapes hostile request values on the page", async () => {
    const hostile = '"><script>alert(1)</script>';
    const { env } = await setup({ realm: { displayName: hostile }, client: { name: hostile } });
    const page = await (await authorize(env, await authorizeUrl({ login_hint: hostile, state: hostile }))).text();
    expect(page).not.toContain("<script>alert(1)</script>");
    expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});

describe("POST /oauth/login", () => {
  it("signs in and sends the browser back to the client with a code, the state, and the issuer", async () => {
    const { env, email } = await setup();
    const { token } = await open(env);
    const res = await login(env, { session: token, email, password: PASSWORD });
    expect(res.status).toBe(302);
    const target = location(res);
    expect(`${target.origin}${target.pathname}`).toBe(REDIRECT);
    expect(target.searchParams.get("state")).toBe("xyz");
    expect(target.searchParams.get("iss")).toBe(`${ORIGIN}/realms/acme`);
    const code = target.searchParams.get("code")!;
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toContain("af_login=;");
  });

  it("issues a code that can be redeemed once, with everything the token endpoint will need", async () => {
    const { env, email, user, client } = await setup();
    const { challenge } = await pkce();
    const { token } = await open(env, { code_challenge: challenge, nonce: "n-123" });
    const code = location(await login(env, { session: token, email, password: PASSWORD })).searchParams.get("code")!;
    const row = await env.DB.prepare("SELECT * FROM authorization_codes").first<Record<string, any>>();
    expect(row).toMatchObject({
      id: await sha256Hex(code),
      user_id: user.id,
      client_ref: client.id,
      redirect_uri: REDIRECT,
      scope: "openid profile",
      nonce: "n-123",
      code_challenge: challenge,
      code_challenge_method: "S256",
      used_at: null,
    });
    expect(row!.expires_at - row!.created_at).toBeLessThanOrEqual(61);
  });

  it("accepts a post whose Origin is this site, as browsers send it", async () => {
    const { env, email } = await setup();
    const { token } = await open(env);
    expect((await login(env, { session: token, email, password: PASSWORD }, { origin: ORIGIN })).status).toBe(302);
  });

  it("uses the session once: it is gone afterwards", async () => {
    const { env, email } = await setup();
    const { token } = await open(env);
    expect((await login(env, { session: token, email, password: PASSWORD })).status).toBe(302);
    const replay = await login(env, { session: token, email, password: PASSWORD });
    expect(replay.status).toBe(400);
    expect(replay.headers.get("location")).toBeNull();
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM authorization_codes").first<{ n: number }>())?.n).toBe(1);
  });

  it("records the sign-in on the user", async () => {
    const { env, email, user } = await setup();
    const { token } = await open(env);
    await login(env, { session: token, email, password: PASSWORD });
    expect((await json(await api(env, `/api/realms/acme/users/${user.id}`))).lastActiveAt).not.toBeNull();
  });

  it("matches the email regardless of case and surrounding spaces", async () => {
    const { env } = await setup();
    const { token } = await open(env);
    expect((await login(env, { session: token, email: "  MIA@Acme.CO ", password: PASSWORD })).status).toBe(302);
  });

  describe("a wrong password", () => {
    it("shows one generic message and keeps the session so the person can try again", async () => {
      const { env, email } = await setup();
      const { token } = await open(env);
      const res = await login(env, { session: token, email, password: "wrong password!" });
      expect(res.status).toBe(401);
      const page = await res.text();
      expect(page).toContain("Invalid email or password.");
      expect(page).toContain(`value="${email}"`);
      expect(page).toContain(`name="session" value="${token}"`);
      expect(page).not.toContain("wrong password!");
      expect((await login(env, { session: token, email, password: PASSWORD })).status).toBe(302);
    });

    it("says exactly the same about an email that does not exist, an account with no password, and a disabled one", async () => {
      const bodies: string[] = [];
      for (const [email, user] of [
        ["nobody@acme.co", {}],
        ["mia@acme.co", { password: null }],
        ["mia@acme.co", { status: "disabled" as const }],
        ["mia@acme.co", { status: "invited" as const }],
      ] as const) {
        const { env } = await setup({ user: { email: "mia@acme.co", ...user } });
        const { token } = await open(env);
        const res = await login(env, { session: token, email, password: PASSWORD });
        expect(res.status).toBe(401);
        bodies.push((await res.text()).replace(/value="[^"]*"/g, "").replace(/nonce="[^"]*"/g, ""));
      }
      expect(new Set(bodies).size).toBe(1);
      expect(bodies[0]).toContain("Invalid email or password.");
    });

    it("locks the account after five failures, even for the right password, then recovers when the lock ends", async () => {
      const { env, email, user } = await setup();
      const { token } = await open(env);
      for (let n = 0; n < 5; n += 1)
        expect((await login(env, { session: token, email, password: `wrong-password-${n}` })).status).toBe(401);
      const locked = await login(env, { session: token, email, password: PASSWORD });
      expect(locked.status).toBe(401);
      expect(await locked.text()).toContain("Invalid email or password.");
      expect(
        (
          await env.DB.prepare("SELECT failed_login_count AS n FROM users WHERE id = ?")
            .bind(user.id)
            .first<{ n: number }>()
        )?.n,
      ).toBe(5);

      await env.DB.prepare("UPDATE users SET locked_until = ? WHERE id = ?")
        .bind(Math.floor(Date.now() / 1000) - 1, user.id)
        .run();
      expect((await login(env, { session: token, email, password: PASSWORD })).status).toBe(302);
    });

    it("checks at most five passwords however many requests arrive at once", async () => {
      const { env, email } = await setup();
      const { token } = await open(env);
      const guesses = [...Array.from({ length: 29 }, (_, n) => `wrong-password-${n}`), PASSWORD];
      const results = await Promise.all(guesses.map((password) => login(env, { session: token, email, password })));
      expect(results.map((res) => res.status)).toEqual(guesses.map(() => 401)); // the right one came after the budget was spent
      const reasons = await env.DB.prepare(
        "SELECT reason, COUNT(*) AS n FROM audit_events WHERE type = 'login' AND actor_email = 'mia@acme.co' GROUP BY reason ORDER BY reason",
      ).all();
      expect(reasons.results).toEqual([
        { reason: "account_locked", n: 25 },
        { reason: "wrong_password", n: 5 },
      ]);
    });

    it("accepts the right password on the last attempt before the lock", async () => {
      const { env, email } = await setup();
      const { token } = await open(env);
      for (let n = 0; n < 4; n += 1) await login(env, { session: token, email, password: `wrong-password-${n}` });
      expect((await login(env, { session: token, email, password: PASSWORD })).status).toBe(302);
    });

    it("is rate limited per client IP before anything is looked up", async () => {
      const { env, email } = await setup();
      const { token } = await open(env);
      const keys: string[] = [];
      const limited = {
        ...env,
        LOGIN_LIMITER: {
          limit: async ({ key }: { key: string }) => {
            keys.push(key);
            return { success: false };
          },
        },
      } as unknown as Env;
      const res = await login(limited, { session: token, email, password: PASSWORD });
      expect(res.status).toBe(429);
      expect(res.headers.get("retry-after")).toBe("60");
      expect(res.headers.get("location")).toBeNull();
      expect(keys).toEqual(["login:unknown"]); // no Cloudflare in front of the tests, so no address
      expect((await login(env, { session: token, email, password: PASSWORD })).status).toBe(302);
    });

    it("an administrator setting a new password lifts the lock", async () => {
      const { env, email, user } = await setup();
      const { token } = await open(env);
      for (let n = 0; n < 5; n += 1) await login(env, { session: token, email, password: `wrong-password-${n}` });
      await api(env, `/api/realms/acme/users/${user.id}/password`, {
        method: "POST",
        body: { password: "brand-new-password" },
      });
      expect((await login(env, { session: token, email, password: "brand-new-password" })).status).toBe(302);
    });
  });

  it("does not issue a code when the realm requires MFA: the person is asked to set up a second step first", async () => {
    const { env, email } = await setup({ realm: { requireMfa: true } });
    const { token } = await open(env);
    const res = await login(env, { session: token, email, password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.text()).toContain("Set up verification");
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM authorization_codes").first<{ n: number }>())?.n).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM login_sessions").first<{ n: number }>())?.n).toBe(1); // still waiting for the second step
  });

  it("fails closed, with no code and no session, when a second step applies but the Worker secret is missing", async () => {
    const { env, email } = await setup({ realm: { requireMfa: true } });
    const { token } = await open(env);
    const res = await login({ ...env, SIGNING_KEY_SECRET: undefined } as Env, {
      session: token,
      email,
      password: PASSWORD,
    });
    expect(res.status).toBe(503);
    expect(res.headers.get("location")).toBeNull();
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM authorization_codes").first<{ n: number }>())?.n).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM login_sessions").first<{ n: number }>())?.n).toBe(0);
  });

  it("asks for both fields", async () => {
    const { env, email } = await setup();
    const { token } = await open(env);
    for (const fields of [
      { email, password: "" },
      { email: "", password: PASSWORD },
      { email, password: "x".repeat(1025) },
    ]) {
      expect((await login(env, { session: token, ...fields })).status).toBe(400);
    }
  });

  describe("forged or stale requests", () => {
    it.each([
      ["no cookie", { cookie: null }],
      ["a cookie that does not match the form", { cookie: "another-token" }],
      ["a request from another website", { origin: "https://evil.example" }],
      ["a request whose Origin is the literal string null (a sandboxed frame)", { origin: "null" }],
    ])("rejects %s", async (_label, options) => {
      const { env, email } = await setup();
      const { token } = await open(env);
      const res = await login(env, { session: token, email, password: PASSWORD }, options);
      expect(res.status).toBe(400);
      expect(res.headers.get("location")).toBeNull();
      expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM authorization_codes").first<{ n: number }>())?.n).toBe(0);
    });

    it("rejects a session token that was never issued, even with a matching cookie", async () => {
      const { env, email } = await setup();
      expect((await login(env, { session: "made-up-token", email, password: PASSWORD })).status).toBe(400);
    });

    it("rejects an expired session", async () => {
      const { env, email } = await setup();
      const { token } = await open(env);
      await env.DB.prepare("UPDATE login_sessions SET expires_at = ?")
        .bind(Math.floor(Date.now() / 1000) - 1)
        .run();
      expect((await login(env, { session: token, email, password: PASSWORD })).status).toBe(400);
    });

    it("rejects the session if the client was disabled after the page was shown", async () => {
      const { env, email, client } = await setup();
      const { token } = await open(env);
      await api(env, `/api/realms/acme/clients/${client.id}`, { method: "PATCH", body: { status: "disabled" } });
      expect((await login(env, { session: token, email, password: PASSWORD })).status).toBe(400);
    });

    it("rejects the session if the realm was disabled after the page was shown", async () => {
      const { env, email } = await setup();
      const { token } = await open(env);
      await api(env, "/api/realms/acme", { method: "PATCH", body: { status: "disabled" } });
      expect((await login(env, { session: token, email, password: PASSWORD })).status).toBe(403);
    });
  });

  describe("realm isolation", () => {
    it("a session started in one realm cannot be completed in another", async () => {
      const { env, email } = await setup();
      await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
      const { token } = await open(env);
      const res = await login(env, { session: token, email, password: PASSWORD }, { realm: "other" });
      expect(res.status).toBe(400);
      expect(res.headers.get("location")).toBeNull();
    });

    it("a user from another realm cannot sign in here, even with the same email and password", async () => {
      const { env, email } = await setup();
      await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
      const other = await json<{ id: string }>(
        await api(env, "/api/realms/other/users", {
          method: "POST",
          body: { email: "someone@other.co", status: "active" },
        }),
      );
      await api(env, `/api/realms/other/users/${other.id}/password`, { method: "POST", body: { password: PASSWORD } });
      const { token } = await open(env);
      const res = await login(env, { session: token, email: "someone@other.co", password: PASSWORD });
      expect(res.status).toBe(401);
      expect(res.headers.get("location")).toBeNull();
      expect(email).toBe("mia@acme.co");
    });
  });
});

describe("PKCE end to end", () => {
  it("carries the challenge from the request to the code, so the token endpoint can check the verifier", async () => {
    const { env, email } = await setup();
    const { verifier, challenge } = await pkce();
    const { token } = await open(env, { code_challenge: challenge });
    const code = location(await login(env, { session: token, email, password: PASSWORD })).searchParams.get("code")!;
    const row = await env.DB.prepare("SELECT code_challenge FROM authorization_codes WHERE id = ?")
      .bind(await sha256Hex(code))
      .first<{ code_challenge: string }>();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    expect(
      btoa(String.fromCharCode(...digest))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, ""),
    ).toBe(row!.code_challenge);
  });
});

describe("POST /api/realms/{realm}/users/{id}/password", () => {
  it("sets a password, reports it, and never returns it", async () => {
    const { env, user } = await setup({ user: { password: null } });
    expect((await json(await api(env, `/api/realms/acme/users/${user.id}`))).hasPassword).toBe(false);
    const res = await api(env, `/api/realms/acme/users/${user.id}/password`, {
      method: "POST",
      body: { password: PASSWORD },
    });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    const fetched = await (await api(env, `/api/realms/acme/users/${user.id}`)).text();
    expect(JSON.parse(fetched).hasPassword).toBe(true);
    expect(fetched).not.toContain(PASSWORD);
    expect(fetched).not.toMatch(/pbkdf2/);
    expect(await (await api(env, "/api/realms/acme/users")).text()).not.toMatch(/pbkdf2/);
  });

  it("stores a salted hash, not the password", async () => {
    const { env, user } = await setup();
    const row = await env.DB.prepare("SELECT password_hash FROM users WHERE id = ?")
      .bind(user.id)
      .first<{ password_hash: string }>();
    expect(row?.password_hash).toMatch(/^pbkdf2-sha256\$100000\$/);
    expect(row?.password_hash).not.toContain(PASSWORD);
  });

  it("enforces the realm's minimum length", async () => {
    const { env, user } = await setup({ realm: { passwordMinLength: 16 } });
    const short = await api(env, `/api/realms/acme/users/${user.id}/password`, {
      method: "POST",
      body: { password: "fifteen-chars!!" },
    });
    expect(short.status).toBe(422);
    expect(await json(short)).toMatchObject({
      error: { issues: [{ path: "password", message: "Use at least 16 characters." }] },
    });
    expect(
      (
        await api(env, `/api/realms/acme/users/${user.id}/password`, {
          method: "POST",
          body: { password: "sixteen-chars!!!" },
        })
      ).status,
    ).toBe(204);
  });

  it.each([
    ["too long", { password: "x".repeat(129) }],
    ["missing", {}],
    ["unknown field", { password: PASSWORD, hash: "x" }],
  ])("rejects a body that is %s", async (_label, body) => {
    const { env, user } = await setup();
    expect((await api(env, `/api/realms/acme/users/${user.id}/password`, { method: "POST", body })).status).toBe(422);
  });

  it("404s for an unknown user or realm, and for a user in another realm", async () => {
    const { env, user } = await setup();
    await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
    const set = (path: string) => api(env, path, { method: "POST", body: { password: PASSWORD } });
    expect((await set("/api/realms/acme/users/11111111-1111-4111-8111-111111111111/password")).status).toBe(404);
    expect((await set("/api/realms/nope/users/11111111-1111-4111-8111-111111111111/password")).status).toBe(404);
    expect((await set(`/api/realms/other/users/${user.id}/password`)).status).toBe(404);
  });
});
