import app from "../../src/index";
import { hashPassword } from "../../src/lib/password";
import { randomToken } from "../../src/lib/secret";

// Signs an administrator in through the real flow (authorize, sign in, token) and returns the Authorization header, so
// the API tests exercise requireAdmin exactly as the admin console does. Requests must use ORIGIN so the issuer matches.
export const ORIGIN = "http://localhost";
export const ADMIN_EMAIL = "admin@test.example";
export const ADMIN_PASSWORD = "an-admin-password-12";
const REDIRECT = `${ORIGIN}/admin/callback`;
const FORM = "application/x-www-form-urlencoded";

const challengeOf = async (verifier: string) =>
  btoa(
    String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** Adds the master realm's administrator and the admin-console client (what scripts/bootstrap-admin.mjs does in production). */
export async function seedAdmin(env: Env, { email = ADMIN_EMAIL, status = "active" } = {}): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO users (id, realm_id, email, email_verified, display_name, status, password_hash, password_updated_at)
     SELECT ?, id, ?, 1, 'Test Admin', ?, ?, strftime('%s', 'now') FROM realms WHERE name = 'master'`,
  )
    .bind(id, email, status, await hashPassword(ADMIN_PASSWORD))
    .run();
  await env.DB.prepare(
    `INSERT OR IGNORE INTO clients (id, realm_id, client_id, name, protocol, client_type, redirect_uris, grant_types, require_pkce)
     SELECT ?, id, 'admin-console', 'Admin console', 'oidc', 'public', ?, '["authorization_code","refresh_token"]', 1 FROM realms WHERE name = 'master'`,
  )
    .bind(crypto.randomUUID(), JSON.stringify([REDIRECT]))
    .run();
  return id;
}

type Tokens = { access_token: string; refresh_token: string };

/** Submits an administrator's password. `mfa` posts the second step; `redeem` and `exchange` swap the final redirect for tokens. */
export async function passwordStep(env: Env, email = ADMIN_EMAIL) {
  const verifier = randomToken(32);
  const query = new URLSearchParams({
    response_type: "code",
    client_id: "admin-console",
    redirect_uri: REDIRECT,
    scope: "openid profile email",
    state: "s",
    code_challenge: await challengeOf(verifier),
    code_challenge_method: "S256",
  });
  const page = await app.request(`${ORIGIN}/realms/master/oauth/authorize?${query}`, {}, env);
  const session = /af_login=([^;]+)/.exec(page.headers.get("set-cookie") ?? "")?.[1] ?? "";
  const post = (path: "login" | "mfa", fields: Record<string, string>) =>
    app.request(
      `${ORIGIN}/realms/master/oauth/${path}`,
      {
        method: "POST",
        headers: { "content-type": FORM, cookie: `af_login=${session}` },
        body: new URLSearchParams({ session, ...fields }),
      },
      env,
    );
  const redeem = async (redirect: Response) => {
    const res = await app.request(
      `${ORIGIN}/realms/master/oauth/token`,
      {
        method: "POST",
        headers: { "content-type": FORM },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: new URL(redirect.headers.get("location")!).searchParams.get("code")!,
          redirect_uri: REDIRECT,
          client_id: "admin-console",
          code_verifier: verifier,
        }),
      },
      env,
    );
    return (await res.json()) as Tokens;
  };
  return {
    res: await post("login", { email, password: ADMIN_PASSWORD }),
    mfa: (fields: Record<string, string>) => post("mfa", fields),
    redeem,
    exchange: async (redirect: Response) => `Bearer ${(await redeem(redirect)).access_token}`,
  };
}

/** The token response for a fresh sign-in of `email` as the admin console, with a password only. */
export async function signIn(env: Env, email = ADMIN_EMAIL): Promise<Tokens> {
  const { res, redeem } = await passwordStep(env, email);
  return redeem(res);
}

const cache = new WeakMap<Env, string>();

/** `Authorization` header for a signed-in administrator of `env`, created on first use. */
export async function adminHeaders(env: Env): Promise<Record<string, string>> {
  let token = cache.get(env);
  if (!token) {
    await seedAdmin(env);
    token = (await signIn(env)).access_token;
    // The sign-in leaves rows other tests count. The token needs none of them except its refresh token: the admin API
    // checks that the sign-in (`sid`) was not logged out.
    for (const table of ["login_sessions", "authorization_codes"])
      await env.DB.prepare(`DELETE FROM ${table} WHERE realm_id = (SELECT id FROM realms WHERE name = 'master')`).run();
    cache.set(env, token);
  }
  return { authorization: `Bearer ${token}` };
}
