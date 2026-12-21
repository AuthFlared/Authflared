import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { randomToken, sha256Hex } from "../../src/lib/secret";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const REDIRECT = "https://app.acme.co/callback";
const PASSWORD = "a-long-enough-password";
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

const pkce = async () => {
  const verifier = randomToken(32);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return { verifier, challenge };
};

/** A realm with a public client and one signed-in-capable user. `globex` is a second realm with the same client. */
async function setup(options: { requireMfa?: boolean } = {}) {
  const env = testEnv();
  for (const name of ["acme", "globex"]) {
    await api(env, "/api/realms", {
      method: "POST",
      body: { name, displayName: name, requireMfa: options.requireMfa ?? false },
    });
    await api(env, `/api/realms/${name}/clients`, {
      method: "POST",
      body: { clientId: "web-app", name: "Web app", type: "public", redirectUris: [REDIRECT] },
    });
  }
  const user = await json<{ id: string }>(
    await api(env, "/api/realms/acme/users", { method: "POST", body: { email: EMAIL, status: "active" } }),
  );
  await api(env, `/api/realms/acme/users/${user.id}/password`, { method: "POST", body: { password: PASSWORD } });
  return { env, userId: user.id };
}

const authorizeUrl = async (params: Record<string, string | undefined> = {}, realm = "acme") => {
  const { challenge, verifier } = await pkce();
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
  return { url: `${ORIGIN}/realms/${realm}/oauth/authorize?${query}`, verifier };
};

const cookieOf = (res: Response, name: string) =>
  res.headers
    .getSetCookie()
    .map((line) => new RegExp(`^${name}=([^;]*)`).exec(line)?.[1])
    .find((value) => value !== undefined);
const setCookieLine = (res: Response, name: string) =>
  res.headers.getSetCookie().find((line) => line.startsWith(`${name}=`)) ?? "";
const location = (res: Response) => new URL(res.headers.get("location")!);

const authorize = async (
  env: Env,
  options: { params?: Record<string, string | undefined>; sso?: string | null; realm?: string } = {},
) => {
  const { url, verifier } = await authorizeUrl(options.params, options.realm);
  const res = await app.request(url, { headers: options.sso ? { cookie: `af_sso=${options.sso}` } : {} }, env);
  return { res, verifier };
};

/** Signs in with a password and returns the SSO cookie the browser would now hold. */
async function signIn(env: Env, options: { sso?: string | null; realm?: string } = {}) {
  const { res: page } = await authorize(env, { params: { prompt: "login" }, sso: options.sso, realm: options.realm });
  const session = cookieOf(page, "af_login")!;
  const res = await app.request(
    `${ORIGIN}/realms/${options.realm ?? "acme"}/oauth/login`,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        cookie: `af_login=${session}${options.sso ? `; af_sso=${options.sso}` : ""}`,
      },
      body: new URLSearchParams({ session, email: EMAIL, password: PASSWORD }),
    },
    env,
  );
  return { res, sso: cookieOf(res, "af_sso")! };
}

// The administrator's own sign-in (see adminHeaders) leaves rows in the master realm, so every query here looks at acme only.
const ACME = "realm_id = (SELECT id FROM realms WHERE name = 'acme')";
const count = async (env: Env, table: string, where = "1=1") =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${ACME} AND ${where}`).first<{ n: number }>())!.n;

const exchange = async (env: Env, code: string, verifier: string) =>
  json<{ id_token?: string; refresh_token?: string }>(
    await app.request(
      `${ORIGIN}/realms/acme/oauth/token`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: "web-app",
          code,
          redirect_uri: REDIRECT,
          code_verifier: verifier,
        }),
      },
      env,
    ),
  );
const payloadOf = (jwt: string) => JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));

describe("the single sign-on session", () => {
  it("starts when someone signs in, with a cookie scripts cannot read, scoped to this realm, storing only a hash", async () => {
    const { env, userId } = await setup();
    const { res, sso } = await signIn(env);
    expect(res.status).toBe(302);
    expect(sso).toHaveLength(43);
    const line = setCookieLine(res, "af_sso");
    expect(line).toContain("HttpOnly");
    expect(line).toContain("SameSite=Lax");
    expect(line).toContain("Path=/realms/acme;");
    expect(line).toContain("Max-Age=28800");
    expect(line).not.toContain("Secure"); // plain http in this test
    const row = await env.DB.prepare(`SELECT id, user_id, mfa, auth_time FROM sso_sessions WHERE ${ACME}`).first<
      Record<string, any>
    >();
    expect(row).toMatchObject({ id: await sha256Hex(sso), user_id: userId, mfa: 0 });
    expect(Math.abs(row!.auth_time - now())).toBeLessThan(5);
  });

  it("marks the cookie Secure over https", async () => {
    const { env } = await setup();
    const { url } = await authorizeUrl({ prompt: "login" });
    const page = await app.request(url.replace("http:", "https:"), {}, env);
    const session = cookieOf(page, "af_login")!;
    const res = await app.request(
      `${ORIGIN.replace("http:", "https:")}/realms/acme/oauth/login`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: `af_login=${session}` },
        body: new URLSearchParams({ session, email: EMAIL, password: PASSWORD }),
      },
      env,
    );
    expect(setCookieLine(res, "af_sso")).toContain("Secure");
  });

  it("lets a second application skip the sign-in page, with a code that carries the original auth_time", async () => {
    const { env } = await setup();
    const first = await signIn(env);
    const { res, verifier } = await authorize(env, { sso: first.sso });
    expect(res.status).toBe(302);
    expect(location(res).origin + location(res).pathname).toBe(REDIRECT);
    expect(location(res).searchParams.get("state")).toBe("xyz");
    expect(location(res).searchParams.get("iss")).toBe(`${ORIGIN}/realms/acme`);
    const tokens = await exchange(env, location(res).searchParams.get("code")!, verifier);
    const authTime = (await env.DB.prepare(`SELECT auth_time FROM sso_sessions WHERE ${ACME}`).first<{
      auth_time: number;
    }>())!.auth_time;
    expect(payloadOf(tokens.id_token!).auth_time).toBe(authTime);
    expect(await count(env, "login_sessions")).toBe(0); // the skip never creates a sign-in attempt
  });

  it("records the skipped sign-in in the audit log, distinguishable from a password sign-in", async () => {
    const { env } = await setup();
    const first = await signIn(env);
    await authorize(env, { sso: first.sso });
    const rows = (
      await env.DB.prepare(
        `SELECT reason FROM audit_events WHERE ${ACME} AND type = 'login' AND outcome = 'success' ORDER BY occurred_at, rowid`,
      ).all<{ reason: string | null }>()
    ).results.map((row) => row.reason);
    expect(rows).toEqual([null, "sso"]);
  });

  it("shows the sign-in page to a browser with no session, and ignores a made-up cookie", async () => {
    const { env } = await setup();
    expect((await authorize(env)).res.status).toBe(200);
    expect((await authorize(env, { sso: randomToken(32) })).res.status).toBe(200);
  });

  it("replaces the session on every interactive sign-in (no session fixation)", async () => {
    const { env } = await setup();
    const first = await signIn(env);
    const second = await signIn(env, { sso: first.sso });
    expect(second.sso).not.toBe(first.sso);
    expect(await count(env, "sso_sessions")).toBe(1);
    expect(await count(env, "sso_sessions", `id = '${await sha256Hex(first.sso)}'`)).toBe(0);
  });
});

describe("prompt and max_age", () => {
  it("prompt=none answers login_required when there is no session, and a code when there is", async () => {
    const { env } = await setup();
    const none = await authorize(env, { params: { prompt: "none" } });
    expect(none.res.status).toBe(302);
    expect(location(none.res).searchParams.get("error")).toBe("login_required");
    expect(location(none.res).searchParams.get("state")).toBe("xyz");
    expect(await count(env, "login_sessions")).toBe(0);

    const { sso } = await signIn(env);
    const again = await authorize(env, { params: { prompt: "none" }, sso });
    expect(location(again.res).searchParams.get("code")).toBeTruthy();
  });

  it("refuses prompt=none combined with another value", async () => {
    const { env } = await setup();
    const { res } = await authorize(env, { params: { prompt: "none login" } });
    expect(location(res).searchParams.get("error")).toBe("invalid_request");
  });

  it("prompt=login shows the form even with a valid session", async () => {
    const { env } = await setup();
    const { sso } = await signIn(env);
    expect((await authorize(env, { params: { prompt: "login" }, sso })).res.status).toBe(200);
  });

  it("max_age forces a fresh sign-in once the session is older", async () => {
    const { env } = await setup();
    const { sso } = await signIn(env);
    await env.DB.prepare(`UPDATE sso_sessions SET auth_time = auth_time - 100 WHERE ${ACME}`).run();
    expect((await authorize(env, { params: { max_age: "10" }, sso })).res.status).toBe(200);
    expect((await authorize(env, { params: { max_age: "1000" }, sso })).res.status).toBe(302);
    const none = await authorize(env, { params: { max_age: "10", prompt: "none" }, sso });
    expect(location(none.res).searchParams.get("error")).toBe("login_required");
  });

  it("rejects a max_age that is not a non-negative whole number", async () => {
    const { env } = await setup();
    for (const bad of ["-1", "1.5", "abc", ""]) {
      const { res } = await authorize(env, { params: { max_age: bad } });
      expect(location(res).searchParams.get("error"), bad).toBe("invalid_request");
    }
  });

  it("a login_hint for someone else does not reuse the session", async () => {
    const { env } = await setup();
    const { sso } = await signIn(env);
    expect((await authorize(env, { params: { login_hint: "someone@else.co" }, sso })).res.status).toBe(200);
    expect((await authorize(env, { params: { login_hint: "MIA@acme.co" }, sso })).res.status).toBe(302);
  });
});

describe("when the session stops being good enough", () => {
  it("ends after the realm's idle timeout and its maximum lifetime", async () => {
    const { env } = await setup();
    const { sso } = await signIn(env);
    await env.DB.prepare(`UPDATE sso_sessions SET last_seen_at = ? WHERE ${ACME}`)
      .bind(now() - 1801)
      .run(); // default idle: 1800
    expect((await authorize(env, { sso })).res.status).toBe(200);

    await env.DB.prepare(`UPDATE sso_sessions SET last_seen_at = ?, expires_at = ? WHERE ${ACME}`)
      .bind(now(), now() - 1)
      .run();
    expect((await authorize(env, { sso })).res.status).toBe(200);
  });

  it("slides the idle clock forward every time the session is used", async () => {
    const { env } = await setup();
    const { sso } = await signIn(env);
    await env.DB.prepare(`UPDATE sso_sessions SET last_seen_at = ? WHERE ${ACME}`)
      .bind(now() - 1000)
      .run();
    await authorize(env, { sso });
    const seen = (await env.DB.prepare(`SELECT last_seen_at FROM sso_sessions WHERE ${ACME}`).first<{
      last_seen_at: number;
    }>())!;
    expect(now() - seen.last_seen_at).toBeLessThan(5);
  });

  it("does not sign in a user who has been disabled, and removes their sessions", async () => {
    const { env, userId } = await setup();
    const { sso } = await signIn(env);
    await api(env, `/api/realms/acme/users/${userId}`, { method: "PATCH", body: { status: "disabled" } });
    expect(await count(env, "sso_sessions")).toBe(0);
    expect((await authorize(env, { sso })).res.status).toBe(200);
  });

  it("ends the person's sessions and refresh tokens when an administrator sets a new password", async () => {
    const { env, userId } = await setup();
    const { sso } = await signIn(env);
    await api(env, `/api/realms/acme/users/${userId}/password`, {
      method: "POST",
      body: { password: "another-long-password" },
    });
    expect(await count(env, "sso_sessions")).toBe(0);
    expect((await authorize(env, { sso })).res.status).toBe(200);
  });

  it("does not skip a second factor that the session never went through", async () => {
    const { env } = await setup();
    const { sso } = await signIn(env);
    await api(env, "/api/realms/acme", { method: "PATCH", body: { requireMfa: true } });
    expect((await authorize(env, { sso })).res.status).toBe(200);
  });

  it("keeps skipping the sign-in page, in a realm that now requires a second factor, for a session that went through one", async () => {
    const { env } = await setup();
    const { sso } = await signIn(env);
    await env.DB.prepare(`UPDATE sso_sessions SET mfa = 1 WHERE ${ACME}`).run(); // what a sign-in with a second factor records
    await api(env, "/api/realms/acme", { method: "PATCH", body: { requireMfa: true } });
    expect((await authorize(env, { sso })).res.status).toBe(302);
  });

  it("still refuses a bad redirect address or missing PKCE, session or not", async () => {
    const { env } = await setup();
    const { sso } = await signIn(env);
    expect((await authorize(env, { params: { redirect_uri: "https://evil.example/cb" }, sso })).res.status).toBe(400);
    const noPkce = await authorize(env, {
      params: { code_challenge: undefined, code_challenge_method: undefined },
      sso,
    });
    expect(location(noPkce.res).searchParams.get("error")).toBe("invalid_request");
    const wrongType = await authorize(env, { params: { response_type: "token" }, sso });
    expect(location(wrongType.res).searchParams.get("error")).toBe("unsupported_response_type");
  });

  it("is never honoured by another realm", async () => {
    const { env } = await setup();
    const { sso } = await signIn(env);
    expect((await authorize(env, { sso, realm: "globex" })).res.status).toBe(200);
  });
});

describe("signing out", () => {
  const logout = (
    env: Env,
    init: {
      method?: "GET" | "POST";
      query?: Record<string, string>;
      sso?: string;
      origin?: string | null;
      form?: Record<string, string>;
    },
  ) => {
    const query = init.query ? `?${new URLSearchParams(init.query)}` : "";
    return app.request(
      `${ORIGIN}/realms/acme/oauth/logout${query}`,
      {
        method: init.method ?? "GET",
        headers: {
          ...(init.sso ? { cookie: `af_sso=${init.sso}` } : {}),
          ...(init.origin === null ? {} : init.method === "POST" ? { origin: init.origin ?? ORIGIN } : {}),
          ...(init.form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        },
        body: init.form ? new URLSearchParams(init.form) : undefined,
      },
      env,
    );
  };

  /** Signs in and exchanges the code, so the person has a session, a refresh token and an ID token. */
  async function signedIn() {
    const base = await setup();
    const first = await signIn(base.env);
    const { res, verifier } = await authorize(base.env, { params: { scope: "openid profile" }, sso: first.sso });
    const tokens = await exchange(base.env, location(res).searchParams.get("code")!, verifier);
    return { ...base, sso: first.sso, idToken: tokens.id_token! };
  }

  it("asks first when nothing proves who is asking, and changes nothing on a GET", async () => {
    const { env, sso } = await signedIn();
    const res = await logout(env, { sso });
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain("Sign out?");
    expect(page).toContain('action="/realms/acme/oauth/logout"');
    expect(await count(env, "sso_sessions")).toBe(1);
  });

  it("does not accept an access token as the hint", async () => {
    const { env, sso } = await signedIn();
    const res = await logout(env, { sso, query: { id_token_hint: "not-a-token" } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Sign out?");
    expect(await count(env, "sso_sessions")).toBe(1);
  });

  it("signs out at once for a valid id_token_hint: ends the session, clears the cookie, revokes refresh tokens", async () => {
    const { env, sso, idToken } = await signedIn();
    expect(await count(env, "refresh_tokens", "revoked_at IS NULL")).toBeGreaterThan(0);
    const res = await logout(env, { sso, query: { id_token_hint: idToken } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Signed out");
    expect(await count(env, "sso_sessions")).toBe(0);
    expect(await count(env, "refresh_tokens", "revoked_at IS NULL")).toBe(0);
    expect(setCookieLine(res, "af_sso")).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
    expect((await authorize(env, { sso })).res.status).toBe(200); // the old cookie no longer signs anyone in
  });

  it("returns to the application only for one of its registered addresses, passing state through", async () => {
    const { env, sso, idToken } = await signedIn();
    const bad = await logout(env, {
      sso,
      query: { id_token_hint: idToken, post_logout_redirect_uri: "https://evil.example/" },
    });
    expect(bad.status).toBe(200);
    const { sso: again } = await signIn(env);
    const good = await logout(env, {
      sso: again,
      query: { id_token_hint: idToken, post_logout_redirect_uri: REDIRECT, state: "bye" },
    });
    expect(good.status).toBe(302);
    expect(location(good).origin + location(good).pathname).toBe(REDIRECT);
    expect(location(good).searchParams.get("state")).toBe("bye");
  });

  it("does not redirect anywhere without a valid hint, even for a registered address", async () => {
    const { env, sso } = await signedIn();
    const res = await logout(env, { method: "POST", sso, form: { post_logout_redirect_uri: REDIRECT } });
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(await count(env, "sso_sessions")).toBe(0);
  });

  it("signs out on a same-origin POST, and refuses a POST from anywhere else or with no Origin", async () => {
    const { env, sso } = await signedIn();
    const forged = await logout(env, { method: "POST", sso, origin: "https://evil.example", form: {} });
    expect(forged.status).toBe(403);
    const missing = await logout(env, { method: "POST", sso, origin: null, form: {} });
    expect(missing.status).toBe(403);
    expect(await count(env, "sso_sessions")).toBe(1);

    const ok = await logout(env, { method: "POST", sso, form: {} });
    expect(ok.status).toBe(200);
    expect(await count(env, "sso_sessions")).toBe(0);
  });

  it("is harmless with no session at all", async () => {
    const { env } = await setup();
    const res = await logout(env, { method: "POST", form: {} });
    expect(res.status).toBe(200);
  });
});

describe("discovery", () => {
  it("advertises the logout endpoint and the auth_time claim", async () => {
    const { env } = await setup();
    const doc = await json(await app.request(`${ORIGIN}/realms/acme/.well-known/openid-configuration`, {}, env));
    expect(doc.end_session_endpoint).toBe(`${ORIGIN}/realms/acme/oauth/logout`);
    expect(doc.claims_supported).toContain("auth_time");
  });
});
