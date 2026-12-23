import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { importVerificationKey, verifyJwt, type PublicJwk } from "../../src/lib/jwt";
import { randomToken, sha256Hex } from "../../src/lib/secret";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const REDIRECT = "https://app.acme.co/callback";
const PASSWORD = "a-long-enough-password";
const SECRET_FORM = "application/x-www-form-urlencoded";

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

const challengeOf = async (verifier: string) =>
  btoa(
    String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

type Options = { realm?: object; client?: object; extraRealms?: string[] };

/** A realm with one confidential client (and its secret), one public client, and one user who can sign in. */
async function setup(options: Options = {}) {
  const env = testEnv();
  await api(env, "/api/realms", { method: "POST", body: { name: "acme", displayName: "Acme Corp", ...options.realm } });
  const confidential = await json<{ client: { id: string }; secret: string }>(
    await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "web-app", name: "Web app", redirectUris: [REDIRECT], ...options.client },
    }),
  );
  const publicClient = await json<{ client: { id: string } }>(
    await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "cli-app", name: "CLI", type: "public", redirectUris: ["http://localhost:8765/callback"] },
    }),
  );
  const user = await json<{ id: string }>(
    await api(env, "/api/realms/acme/users", {
      method: "POST",
      body: { email: "mia@acme.co", displayName: "Mia Chen", status: "active", emailVerified: true },
    }),
  );
  await api(env, `/api/realms/acme/users/${user.id}/password`, { method: "POST", body: { password: PASSWORD } });
  return {
    env,
    secret: confidential.secret,
    confidentialId: confidential.client.id,
    publicId: publicClient.client.id,
    userId: user.id,
  };
}

/** Walks the real browser flow (authorize, then sign in) and returns the code the client would receive. */
async function getCode(
  env: Env,
  params: {
    client?: string;
    redirect?: string;
    scope?: string;
    nonce?: string;
    verifier?: string | null;
    realm?: string;
    email?: string;
    claims?: string;
  } = {},
) {
  const verifier = params.verifier === undefined ? randomToken(32) : params.verifier;
  const realm = params.realm ?? "acme";
  const query = new URLSearchParams({
    response_type: "code",
    client_id: params.client ?? "web-app",
    redirect_uri: params.redirect ?? REDIRECT,
    scope: params.scope ?? "openid profile email",
    state: "xyz",
    ...(params.claims ? { claims: params.claims } : {}),
    ...(params.nonce ? { nonce: params.nonce } : {}),
    ...(verifier ? { code_challenge: await challengeOf(verifier), code_challenge_method: "S256" } : {}),
  });
  const page = await app.request(`${ORIGIN}/realms/${realm}/oauth/authorize?${query}`, {}, env);
  const session = /af_login=([^;]+)/.exec(page.headers.get("set-cookie") ?? "")?.[1] ?? "";
  const login = await app.request(
    `${ORIGIN}/realms/${realm}/oauth/login`,
    {
      method: "POST",
      headers: { "content-type": SECRET_FORM, cookie: `af_login=${session}` },
      body: new URLSearchParams({ session, email: params.email ?? "mia@acme.co", password: PASSWORD }),
    },
    env,
  );
  const code = new URL(login.headers.get("location")!).searchParams.get("code")!;
  return { code, verifier };
}

type Body = Record<string, string | undefined>;
const basic = (id: string, secret: string) =>
  `Basic ${btoa(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`)}`;
const token = (env: Env, body: Body, init: { authorization?: string; realm?: string; contentType?: string } = {}) =>
  app.request(
    `${ORIGIN}/realms/${init.realm ?? "acme"}/oauth/token`,
    {
      method: "POST",
      headers: {
        "content-type": init.contentType ?? SECRET_FORM,
        ...(init.authorization ? { authorization: init.authorization } : {}),
      },
      body: new URLSearchParams(Object.entries(body).filter(([, v]) => v !== undefined) as [string, string][]),
    },
    env,
  );

const jwks = async (env: Env, realm = "acme") =>
  (await json<{ keys: PublicJwk[] }>(await app.request(`${ORIGIN}/realms/${realm}/oauth/jwks`, {}, env))).keys;
const decode = (jwt: string) => JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));

/** Trades a fresh code for tokens as the confidential client. */
async function exchange(env: Env, secret: string, params: Parameters<typeof getCode>[1] = {}) {
  const { code, verifier } = await getCode(env, params);
  return token(
    env,
    { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier ?? undefined },
    { authorization: basic("web-app", secret) },
  );
}

describe("GET /oauth/jwks", () => {
  it("publishes the realm's public key, with only public members", async () => {
    const { env } = await setup();
    const res = await app.request(`${ORIGIN}/realms/acme/oauth/jwks`, {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("cache-control")).toContain("max-age");
    const { keys } = await json<{ keys: Record<string, unknown>[] }>(res);
    expect(keys).toHaveLength(1);
    expect(Object.keys(keys[0]).sort()).toEqual(["alg", "e", "kid", "kty", "n", "use"]);
    expect(keys[0]).toMatchObject({ kty: "RSA", use: "sig", alg: "RS256" });
    for (const secretMember of ["d", "p", "q", "dp", "dq", "qi", "key_ops", "ext"])
      expect(keys[0]).not.toHaveProperty(secretMember);
  });

  it("creates exactly one key however often it is asked, and keeps serving the same one", async () => {
    const { env } = await setup();
    const [first, second] = [await jwks(env), await jwks(env)];
    expect(first[0].kid).toBe(second[0].kid);
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM signing_keys WHERE realm_id = (SELECT id FROM realms WHERE name = 'acme')",
    ).first<{ n: number }>();
    expect(count?.n).toBe(1);
  });

  it("gives each realm its own key", async () => {
    const { env } = await setup();
    await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
    expect((await jwks(env, "acme"))[0].kid).not.toBe((await jwks(env, "other"))[0].kid);
  });

  it("never stores the private key in the clear", async () => {
    const { env } = await setup();
    await jwks(env);
    const row = await env.DB.prepare("SELECT public_jwk, private_jwk_enc FROM signing_keys").first<
      Record<string, string>
    >();
    expect(row?.public_jwk).not.toContain('"d"');
    expect(row?.private_jwk_enc).not.toContain('"d"');
    expect(row?.private_jwk_enc).not.toContain("kty");
  });

  it("is a JSON 404 for an unknown realm and for a disabled one", async () => {
    const { env } = await setup({ realm: { status: "disabled" } });
    expect((await app.request(`${ORIGIN}/realms/nope-realm/oauth/jwks`, {}, env)).status).toBe(404);
    const disabled = await app.request(`${ORIGIN}/realms/acme/oauth/jwks`, {}, env);
    expect(disabled.status).toBe(404);
    expect((await json(disabled)).error.code).toBe("realm_unavailable");
  });

  it("refuses to run without a usable signing secret, rather than storing a key it cannot protect", async () => {
    const { env } = await setup();
    for (const SIGNING_KEY_SECRET of [undefined, "too-short"]) {
      const res = await app.request(`${ORIGIN}/realms/acme/oauth/jwks`, {}, { ...env, SIGNING_KEY_SECRET } as Env);
      expect(res.status).toBe(500);
    }
    expect(
      (
        await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM signing_keys WHERE realm_id = (SELECT id FROM realms WHERE name = 'acme')",
        ).first<{ n: number }>()
      )?.n,
    ).toBe(0);
  });
});

describe("POST /oauth/token: authorization_code", () => {
  it("exchanges a code for tokens whose signatures verify against the published key", async () => {
    const { env, secret, userId } = await setup({ realm: { accessTokenTtl: 600 } });
    const res = await exchange(env, secret, { nonce: "n-0S6_WzA2Mj" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("pragma")).toBe("no-cache");
    const body = await json(res);
    expect(body).toMatchObject({ token_type: "Bearer", expires_in: 600, scope: "openid profile email" });
    expect(body.refresh_token).toBeTruthy();

    const [key] = await jwks(env);
    const access = await verifyJwt(body.access_token, key);
    const id = await verifyJwt(body.id_token, key);
    expect(access && id).toBeTruthy();

    const issuer = (await json(await app.request(`${ORIGIN}/realms/acme/.well-known/openid-configuration`, {}, env)))
      .issuer;
    expect(access!.header).toMatchObject({ alg: "RS256", typ: "at+jwt", kid: key.kid });
    expect(access!.payload).toMatchObject({
      iss: issuer,
      sub: userId,
      aud: "web-app",
      client_id: "web-app",
      scope: "openid profile email",
    });
    expect(access!.payload.jti).toBeTruthy();
    expect((access!.payload.exp as number) - (access!.payload.iat as number)).toBe(600);

    expect(id!.header).toMatchObject({ alg: "RS256", kid: key.kid });
    expect(id!.payload).toMatchObject({
      iss: issuer,
      sub: userId,
      aud: "web-app",
      nonce: "n-0S6_WzA2Mj",
      acr: "urn:authflared:acr:1fa",
    });
    for (const claim of ["name", "email", "email_verified"]) expect(id!.payload).not.toHaveProperty(claim);
    expect((id!.payload.exp as number) - (id!.payload.iat as number)).toBe(600);
  });

  it("answers the claims parameter in the ID token, and again when it is refreshed", async () => {
    const { env, secret } = await setup();
    const claims = JSON.stringify({
      id_token: { email: null, unknown: null },
      userinfo: { name: { essential: true } },
    });
    const first = await json(await exchange(env, secret, { scope: "openid", claims }));
    expect(decode(first.id_token)).toMatchObject({ email: "mia@acme.co" });
    expect(decode(first.id_token)).not.toHaveProperty("name");
    const next = await json(
      await token(
        env,
        { grant_type: "refresh_token", refresh_token: first.refresh_token },
        { authorization: basic("web-app", secret) },
      ),
    );
    expect(decode(next.id_token)).toMatchObject({ email: "mia@acme.co" });
    expect(decode(next.id_token)).not.toHaveProperty("acr");
    const info = await app.request(
      `${ORIGIN}/realms/acme/oauth/userinfo`,
      { headers: { authorization: `Bearer ${next.access_token}` } },
      env,
    );
    const person = await json(info);
    expect(person).toMatchObject({ name: "Mia Chen" });
    expect(person).not.toHaveProperty("email");
  });

  it("includes only the claims the granted scope allows, and no ID token without openid", async () => {
    const { env, secret } = await setup({ client: { protocol: "oauth2" } });
    const openidOnly = await json(await exchange(env, secret, { scope: "openid" }));
    expect(decode(openidOnly.id_token)).not.toHaveProperty("email");
    expect(decode(openidOnly.id_token)).not.toHaveProperty("name");
    const noOpenid = await json(await exchange(env, secret, { scope: "read" }));
    expect(noOpenid.id_token).toBeUndefined();
    expect(noOpenid.access_token).toBeTruthy();
  });

  it("does not verify with another realm's key", async () => {
    const { env, secret } = await setup();
    await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
    const [otherKey] = await jwks(env, "other");
    const body = await json(await exchange(env, secret));
    expect(await verifyJwt(body.access_token, otherKey)).toBeNull(); // wrong kid
    const [header] = body.access_token.split(".");
    const claimed = JSON.parse(atob(header.replace(/-/g, "+").replace(/_/g, "/"))).kid;
    expect(await verifyJwt(body.access_token, { ...otherKey, kid: claimed })).toBeNull(); // right kid, wrong key: the signature itself fails
    // and the signature really is checked: flip a byte of the payload
    const [key] = await jwks(env);
    const [h, p, s] = body.access_token.split(".");
    expect(await verifyJwt(`${h}.${p.slice(0, -2)}AA.${s}`, key)).toBeNull();
    expect(await importVerificationKey(key)).toBeTruthy();
  });

  it("accepts client_secret_post as well as Basic", async () => {
    const { env, secret } = await setup();
    const { code, verifier } = await getCode(env);
    const res = await token(env, {
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier!,
      client_id: "web-app",
      client_secret: secret,
    });
    expect(res.status).toBe(200);
  });

  it("lets a public client redeem with PKCE alone", async () => {
    const { env } = await setup();
    const redirect = "http://localhost:8765/callback";
    const { code, verifier } = await getCode(env, { client: "cli-app", redirect });
    const res = await token(env, {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirect,
      code_verifier: verifier!,
      client_id: "cli-app",
    });
    expect(res.status).toBe(200);
    expect((await json(res)).access_token).toBeTruthy();
  });

  describe("rejects with invalid_grant", () => {
    const grantError = async (res: Response) => {
      expect(res.status).toBe(400);
      expect(await json(res)).toMatchObject({
        error: "invalid_grant",
        error_description: "The authorization code is invalid, expired, or was already used.",
      });
    };

    it("a code that was already redeemed", async () => {
      const { env, secret } = await setup();
      const { code, verifier } = await getCode(env);
      const body = { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier! };
      expect((await token(env, body, { authorization: basic("web-app", secret) })).status).toBe(200);
      await grantError(await token(env, body, { authorization: basic("web-app", secret) }));
    });

    it("a code that was already redeemed, and ends the sign-in it started", async () => {
      const { env, secret } = await setup();
      const { code, verifier } = await getCode(env);
      const authorization = basic("web-app", secret);
      const body = { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier! };
      const first = await json(await token(env, body, { authorization }));
      const userinfo = async () =>
        (
          await app.request(
            `${ORIGIN}/realms/acme/oauth/userinfo`,
            { headers: { authorization: `Bearer ${first.access_token}` } },
            env,
          )
        ).status;
      expect(await userinfo()).toBe(200);

      // Another client holding the code cannot end this one's sign-in.
      await token(env, { ...body, client_id: "cli-app" });
      expect(await userinfo()).toBe(200);

      expect((await token(env, body, { authorization })).status).toBe(400);
      expect(await userinfo()).toBe(401);
      const refresh = { grant_type: "refresh_token", refresh_token: first.refresh_token };
      expect((await token(env, refresh, { authorization })).status).toBe(400);
    });

    it("a code that never existed", async () => {
      const { env, secret } = await setup();
      await grantError(
        await token(
          env,
          {
            grant_type: "authorization_code",
            code: randomToken(32),
            redirect_uri: REDIRECT,
            code_verifier: randomToken(32),
          },
          { authorization: basic("web-app", secret) },
        ),
      );
    });

    it("a redirect_uri that differs from the authorization request", async () => {
      const { env, secret } = await setup();
      const { code, verifier } = await getCode(env);
      await grantError(
        await token(
          env,
          { grant_type: "authorization_code", code, redirect_uri: `${REDIRECT}/`, code_verifier: verifier! },
          { authorization: basic("web-app", secret) },
        ),
      );
    });

    it("a wrong PKCE verifier, and the code is burned by the attempt", async () => {
      const { env, secret } = await setup();
      const { code, verifier } = await getCode(env);
      const good = { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier! };
      await grantError(
        await token(env, { ...good, code_verifier: randomToken(32) }, { authorization: basic("web-app", secret) }),
      );
      await grantError(await token(env, good, { authorization: basic("web-app", secret) }));
    });

    it("a missing PKCE verifier", async () => {
      const { env, secret } = await setup();
      const { code } = await getCode(env);
      await grantError(
        await token(
          env,
          { grant_type: "authorization_code", code, redirect_uri: REDIRECT },
          { authorization: basic("web-app", secret) },
        ),
      );
    });

    it("a verifier sent for a code that had no challenge", async () => {
      const { env, secret } = await setup({ client: { requirePkce: false } });
      const { code } = await getCode(env, { verifier: null });
      await grantError(
        await token(
          env,
          { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: randomToken(32) },
          { authorization: basic("web-app", secret) },
        ),
      );
    });

    it("another client's code", async () => {
      const { env } = await setup();
      const { code, verifier } = await getCode(env);
      await grantError(
        await token(env, {
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT,
          code_verifier: verifier!,
          client_id: "cli-app",
        }),
      );
    });

    it("a code issued by another realm", async () => {
      const { env, secret } = await setup();
      await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
      const otherSecret = (
        await json<{ secret: string }>(
          await api(env, "/api/realms/other/clients", {
            method: "POST",
            body: { clientId: "web-app", name: "Web app", redirectUris: [REDIRECT] },
          }),
        )
      ).secret;
      const { code, verifier } = await getCode(env);
      expect(otherSecret).not.toBe(secret);
      await grantError(
        await token(
          env,
          { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier! },
          { authorization: basic("web-app", otherSecret), realm: "other" },
        ),
      );
    });

    it("an expired code", async () => {
      const { env, secret } = await setup();
      const { code, verifier } = await getCode(env);
      await env.DB.prepare("UPDATE authorization_codes SET expires_at = 1 WHERE id = ?")
        .bind(await sha256Hex(code))
        .run();
      await grantError(
        await token(
          env,
          { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier! },
          { authorization: basic("web-app", secret) },
        ),
      );
    });

    it("a user who was disabled after signing in", async () => {
      const { env, secret, userId } = await setup();
      const { code, verifier } = await getCode(env);
      await api(env, `/api/realms/acme/users/${userId}`, { method: "PATCH", body: { status: "disabled" } });
      await grantError(
        await token(
          env,
          { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier! },
          { authorization: basic("web-app", secret) },
        ),
      );
    });
  });

  describe("client authentication", () => {
    const code = async (env: Env) => {
      const { code, verifier } = await getCode(env);
      return { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier! };
    };

    it("answers a wrong secret with 401 invalid_client and a Basic challenge", async () => {
      const { env } = await setup();
      const res = await token(env, await code(env), { authorization: basic("web-app", "afs_wrong") });
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toMatch(/^Basic/);
      expect((await json(res)).error).toBe("invalid_client");
    });

    it("answers a missing secret, an unknown client, and a disabled client identically", async () => {
      const { env, secret } = await setup();
      await api(env, "/api/realms/acme/clients", {
        method: "POST",
        body: { clientId: "off-app", name: "Off", status: "disabled", redirectUris: [REDIRECT] },
      });
      const body = await code(env);
      const answers = await Promise.all([
        token(env, { ...body, client_id: "web-app" }),
        token(env, { ...body, client_id: "ghost" }, { authorization: undefined }),
        token(env, body, { authorization: basic("off-app", secret) }),
        token(env, body, { authorization: basic("ghost", secret) }),
      ]);
      for (const res of answers) expect(res.status).toBe(401);
      expect(
        new Set(await Promise.all(answers.slice(2).map(async (res) => (await json(res)).error_description))).size,
      ).toBe(1);
    });

    it("refuses two authentication methods at once", async () => {
      const { env, secret } = await setup();
      const res = await token(
        env,
        { ...(await code(env)), client_secret: secret },
        { authorization: basic("web-app", secret) },
      );
      expect(res.status).toBe(400);
      expect((await json(res)).error).toBe("invalid_request");
    });

    it("refuses a public client that presents a secret, and does not let the Basic id and body id disagree", async () => {
      const { env, secret } = await setup();
      expect((await token(env, { ...(await code(env)), client_id: "cli-app", client_secret: secret })).status).toBe(
        401,
      );
      expect(
        (await token(env, { ...(await code(env)), client_id: "cli-app" }, { authorization: basic("web-app", secret) }))
          .status,
      ).toBe(401);
    });

    it("decodes a Basic header that url-encodes the secret", async () => {
      const { env } = await setup();
      const res = await token(env, await code(env), { authorization: `Basic ${btoa("web-app:a%2Bb")}` });
      expect(res.status).toBe(401); // wrong secret, but the header parsed: it is invalid_client, not invalid_request
      expect((await json(res)).error).toBe("invalid_client");
    });
  });

  describe("request validation", () => {
    it("requires a form body", async () => {
      const { env, secret } = await setup();
      const res = await token(
        env,
        { grant_type: "authorization_code" },
        { authorization: basic("web-app", secret), contentType: "application/json" },
      );
      expect(res.status).toBe(400);
      expect((await json(res)).error).toBe("invalid_request");
    });

    it("names unsupported grants", async () => {
      const { env, secret } = await setup();
      expect(
        (await json(await token(env, { grant_type: "password" }, { authorization: basic("web-app", secret) }))).error,
      ).toBe("unsupported_grant_type");
      expect((await json(await token(env, {}, { authorization: basic("web-app", secret) }))).error).toBe(
        "invalid_request",
      );
    });

    it("refuses a grant the client is not configured for", async () => {
      const { env, secret } = await setup({ client: { grantTypes: ["authorization_code"] } });
      const res = await token(
        env,
        { grant_type: "refresh_token", refresh_token: "x" },
        { authorization: basic("web-app", secret) },
      );
      expect((await json(res)).error).toBe("unauthorized_client");
    });

    it("refuses repeated parameters", async () => {
      const { env, secret } = await setup();
      const res = await app.request(
        `${ORIGIN}/realms/acme/oauth/token`,
        {
          method: "POST",
          headers: { "content-type": SECRET_FORM, authorization: basic("web-app", secret) },
          body: "grant_type=authorization_code&code=a&code=b&redirect_uri=x",
        },
        env,
      );
      expect((await json(res)).error).toBe("invalid_request");
    });

    it("answers a preflight, so browser apps can call it", async () => {
      const { env } = await setup();
      const res = await app.request(`${ORIGIN}/realms/acme/oauth/token`, { method: "OPTIONS" }, env);
      expect(res.status).toBe(204);
      expect(res.headers.get("access-control-allow-headers")).toContain("Authorization");
    });

    it("is a JSON 404 for an unknown realm, and an error for a disabled one", async () => {
      const { env } = await setup();
      expect((await token(env, { grant_type: "authorization_code" }, { realm: "nope-realm" })).status).toBe(404);
      await api(env, "/api/realms/acme", { method: "PATCH", body: { status: "disabled" } });
      expect((await token(env, { grant_type: "authorization_code" })).status).toBe(400);
    });

    it("answers 500 server_error, not a crash, when the signing secret is missing", async () => {
      const { env, secret } = await setup();
      const { code, verifier } = await getCode(env);
      const res = await app.request(
        `${ORIGIN}/realms/acme/oauth/token`,
        {
          method: "POST",
          headers: { "content-type": SECRET_FORM, authorization: basic("web-app", secret) },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: REDIRECT,
            code_verifier: verifier!,
          }),
        },
        { ...env, SIGNING_KEY_SECRET: undefined } as Env,
      );
      expect(res.status).toBe(500);
      expect((await json(res)).error).toBe("server_error");
    });
  });
});

describe("POST /oauth/token: refresh_token", () => {
  const refresh = (env: Env, secret: string, refreshToken: string, extra: Body = {}) =>
    token(
      env,
      { grant_type: "refresh_token", refresh_token: refreshToken, ...extra },
      { authorization: basic("web-app", secret) },
    );
  const first = async (options: Options = {}) => {
    const ctx = await setup(options);
    const tokens = await json(await exchange(ctx.env, ctx.secret));
    return { ...ctx, tokens };
  };

  it("rotates: a new access token and a new refresh token, and the old one stops working", async () => {
    const { env, secret, tokens } = await first();
    const res = await refresh(env, secret, tokens.refresh_token);
    expect(res.status).toBe(200);
    const next = await json(res);
    expect(next.refresh_token).toBeTruthy();
    expect(next.refresh_token).not.toBe(tokens.refresh_token);
    expect(next.access_token).not.toBe(tokens.access_token);
    expect(next.scope).toBe("openid profile email");
    expect(await verifyJwt(next.access_token, (await jwks(env))[0])).toBeTruthy();
    expect((await json(await refresh(env, secret, tokens.refresh_token))).error).toBe("invalid_grant");
  });

  it("revokes the whole family when a used token is replayed", async () => {
    const { env, secret, tokens } = await first();
    const next = await json(await refresh(env, secret, tokens.refresh_token));
    expect((await refresh(env, secret, tokens.refresh_token)).status).toBe(400); // the replay
    expect((await json(await refresh(env, secret, next.refresh_token))).error).toBe("invalid_grant"); // so the newest one is dead too
  });

  it("leaves no working token behind when a token is presented several times at once", async () => {
    const { env, secret, userId } = await setup();
    const { code, verifier } = await getCode(env);
    const authorization = basic("web-app", secret);
    const first = await json(
      await token(
        env,
        { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier! },
        { authorization },
      ),
    );
    const refresh = (value: string) =>
      token(env, { grant_type: "refresh_token", refresh_token: value }, { authorization });
    const results = await Promise.all(Array.from({ length: 5 }, () => refresh(first.refresh_token)));
    for (const res of results.filter((res) => res.status === 200))
      expect((await refresh((await json(res)).refresh_token)).status).toBe(400);
    const live = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM refresh_tokens WHERE revoked_at IS NULL AND user_id = ?",
    )
      .bind(userId)
      .first();
    expect(live).toEqual({ n: 0 });
  });

  it("with rotation off, keeps the same token valid and does not reissue it", async () => {
    const { env, secret, tokens } = await first({ realm: { refreshTokenRotation: false } });
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await refresh(env, secret, tokens.refresh_token);
      expect(res.status).toBe(200);
      expect((await json(res)).refresh_token).toBeUndefined();
    }
  });

  it("still rotates a public client's token with rotation off, and a replay ends the sign-in", async () => {
    const { env } = await setup({ realm: { refreshTokenRotation: false } });
    const redirect = "http://localhost:8765/callback";
    const { code, verifier } = await getCode(env, { client: "cli-app", redirect });
    const tokens = await json(
      await token(env, {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirect,
        code_verifier: verifier!,
        client_id: "cli-app",
      }),
    );
    const again = (value: string) =>
      token(env, { grant_type: "refresh_token", refresh_token: value, client_id: "cli-app" });
    const next = await json(await again(tokens.refresh_token));
    expect(next.refresh_token).toBeTruthy();
    expect(next.refresh_token).not.toBe(tokens.refresh_token);
    expect((await again(tokens.refresh_token)).status).toBe(400);
    expect((await again(next.refresh_token)).status).toBe(400);
  });

  it("can narrow the scope but never widen it", async () => {
    const { env, secret, tokens } = await first();
    const narrowed = await json(await refresh(env, secret, tokens.refresh_token, { scope: "openid" }));
    expect(narrowed.scope).toBe("openid");
    expect(decode(narrowed.id_token)).not.toHaveProperty("email");
    const wider = await refresh(env, secret, narrowed.refresh_token, { scope: "openid admin" });
    expect((await json(wider)).error).toBe("invalid_scope");
  });

  it("belongs to the client it was issued to", async () => {
    const { env, secret, tokens } = await first();
    const res = await token(env, {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: "cli-app",
    }); // the public client
    expect((await json(res)).error).toBe("invalid_grant");
    // the rightful client is unaffected by the stranger's attempt
    expect((await refresh(env, secret, tokens.refresh_token)).status).toBe(200);
  });

  it("is refused once it has expired, or the user was disabled", async () => {
    const { env, secret, tokens } = await first();
    await env.DB.prepare("UPDATE refresh_tokens SET expires_at = 1").run();
    expect((await refresh(env, secret, tokens.refresh_token)).status).toBe(400);

    const again = await setup();
    const t = await json(await exchange(again.env, again.secret));
    await api(again.env, `/api/realms/acme/users/${again.userId}`, { method: "PATCH", body: { status: "disabled" } });
    expect((await json(await refresh(again.env, again.secret, t.refresh_token))).error).toBe("invalid_grant");
    // Enabling them again does not bring the old sign-in back: they sign in afresh.
    await api(again.env, `/api/realms/acme/users/${again.userId}`, { method: "PATCH", body: { status: "active" } });
    expect((await json(await refresh(again.env, again.secret, t.refresh_token))).error).toBe("invalid_grant");
  });

  it("is not issued to a client that has no refresh_token grant", async () => {
    const { env, secret } = await setup({ client: { grantTypes: ["authorization_code"] } });
    expect((await json(await exchange(env, secret))).refresh_token).toBeUndefined();
  });

  it("stores only a hash of the token", async () => {
    const { env, tokens } = await first();
    const row = await env.DB.prepare(
      "SELECT id FROM refresh_tokens WHERE realm_id = (SELECT id FROM realms WHERE name = 'acme')",
    ).first<{ id: string }>();
    expect(row?.id).toBe(await sha256Hex(tokens.refresh_token));
  });
});

describe("POST /oauth/revoke (logout)", () => {
  const revoke = (env: Env, body: Body, init: { authorization?: string; realm?: string; contentType?: string } = {}) =>
    app.request(
      `${ORIGIN}/realms/${init.realm ?? "acme"}/oauth/revoke`,
      {
        method: "POST",
        headers: {
          "content-type": init.contentType ?? SECRET_FORM,
          ...(init.authorization ? { authorization: init.authorization } : {}),
        },
        body: new URLSearchParams(Object.entries(body).filter(([, v]) => v !== undefined) as [string, string][]),
      },
      env,
    );
  const refresh = (env: Env, secret: string, refreshToken: string) =>
    token(
      env,
      { grant_type: "refresh_token", refresh_token: refreshToken },
      { authorization: basic("web-app", secret) },
    );
  const liveTokens = async (env: Env) =>
    (await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM refresh_tokens WHERE revoked_at IS NULL AND realm_id = (SELECT id FROM realms WHERE name = 'acme')",
    ).first<{ n: number }>())!.n;
  const signedIn = async (options: Options = {}) => {
    const ctx = await setup(options);
    return { ...ctx, tokens: await json(await exchange(ctx.env, ctx.secret)) };
  };

  it("revokes a refresh token: it answers 200 with no body and the token stops working", async () => {
    const { env, secret, tokens } = await signedIn();
    const res = await revoke(env, { token: tokens.refresh_token }, { authorization: basic("web-app", secret) });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect((await json(await refresh(env, secret, tokens.refresh_token))).error).toBe("invalid_grant");
    expect(await liveTokens(env)).toBe(0);
  });

  it("ends the whole sign-in, including the token a refresh handed out", async () => {
    const { env, secret, tokens } = await signedIn();
    const next = await json(await refresh(env, secret, tokens.refresh_token));
    expect(await liveTokens(env)).toBe(2); // the used token and its replacement are one sign-in, both still unrevoked
    await revoke(env, { token: next.refresh_token }, { authorization: basic("web-app", secret) });
    expect(await liveTokens(env)).toBe(0);
    expect((await json(await refresh(env, secret, next.refresh_token))).error).toBe("invalid_grant");
  });

  it("accepts client credentials in the body, and a hint it does not need", async () => {
    const { env, secret, tokens } = await signedIn();
    const res = await revoke(env, {
      token: tokens.refresh_token,
      token_type_hint: "refresh_token",
      client_id: "web-app",
      client_secret: secret,
    });
    expect(res.status).toBe(200);
    expect(await liveTokens(env)).toBe(0);
  });

  it("works for a public client, which has no secret", async () => {
    const { env } = await setup();
    const { code, verifier } = await getCode(env, { client: "cli-app", redirect: "http://localhost:8765/callback" });
    const tokens = await json(
      await token(env, {
        grant_type: "authorization_code",
        client_id: "cli-app",
        code,
        redirect_uri: "http://localhost:8765/callback",
        code_verifier: verifier ?? undefined,
      }),
    );
    expect(tokens.refresh_token).toBeTruthy();
    expect((await revoke(env, { token: tokens.refresh_token, client_id: "cli-app" })).status).toBe(200);
    expect(await liveTokens(env)).toBe(0);
  });

  it("answers 200 and changes nothing for a token it does not know, an access token, or garbage", async () => {
    const { env, secret, tokens } = await signedIn();
    for (const value of ["no-such-token", tokens.access_token, "x".repeat(2000)]) {
      expect((await revoke(env, { token: value }, { authorization: basic("web-app", secret) })).status).toBe(200);
    }
    expect(await liveTokens(env)).toBe(1);
    expect((await refresh(env, secret, tokens.refresh_token)).status).toBe(200);
  });

  it("does not let one client revoke another client's token, and does not say so", async () => {
    const { env, secret, tokens } = await signedIn();
    const res = await revoke(env, { token: tokens.refresh_token, client_id: "cli-app" });
    expect(res.status).toBe(200);
    expect(await liveTokens(env)).toBe(1);
    expect((await refresh(env, secret, tokens.refresh_token)).status).toBe(200);
  });

  it("does not let one realm revoke another realm's token", async () => {
    const { env, secret, tokens } = await signedIn();
    await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
    await api(env, "/api/realms/other/clients", {
      method: "POST",
      body: { clientId: "web-app", name: "Web", redirectUris: [REDIRECT] },
    });
    // A client of the same name in another realm cannot even authenticate with this secret.
    const res = await revoke(
      env,
      { token: tokens.refresh_token },
      { authorization: basic("web-app", secret), realm: "other" },
    );
    expect(res.status).toBe(401);
    expect(await liveTokens(env)).toBe(1);
  });

  it("requires client authentication", async () => {
    const { env, secret, tokens } = await signedIn();
    for (const init of [
      {},
      { authorization: basic("web-app", "wrong-secret") },
      { authorization: basic("nobody", secret) },
    ]) {
      const res = await revoke(env, { token: tokens.refresh_token }, init);
      expect(res.status).toBe(401);
      expect((await json(res)).error).toBe("invalid_client");
    }
    expect(await liveTokens(env)).toBe(1);
  });

  it("rejects a request with no token, the wrong content type, or a repeated parameter", async () => {
    const { env, secret, tokens } = await signedIn();
    const auth = { authorization: basic("web-app", secret) };
    expect((await json(await revoke(env, {}, auth))).error).toBe("invalid_request");
    expect(
      (await revoke(env, { token: tokens.refresh_token }, { ...auth, contentType: "application/json" })).status,
    ).toBe(400);
    expect(
      (
        await app.request(
          `${ORIGIN}/realms/acme/oauth/revoke`,
          { method: "POST", headers: { "content-type": SECRET_FORM, ...auth }, body: "token=a&token=b" },
          env,
        )
      ).status,
    ).toBe(400);
    expect(await liveTokens(env)).toBe(1);
  });

  it("refuses in a disabled realm and for an unknown realm", async () => {
    const { env, secret, tokens } = await signedIn();
    await api(env, "/api/realms/acme", { method: "PATCH", body: { status: "disabled" } });
    expect(
      (await revoke(env, { token: tokens.refresh_token }, { authorization: basic("web-app", secret) })).status,
    ).toBe(400);
    expect((await revoke(env, { token: "x" }, { authorization: basic("web-app", secret), realm: "nope" })).status).toBe(
      404,
    );
  });

  it("answers CORS preflights so browser apps can log out", async () => {
    const { env } = await setup();
    const res = await app.request(`${ORIGIN}/realms/acme/oauth/revoke`, { method: "OPTIONS" }, env);
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-methods")).toBe("POST");
  });

  it("puts the sign-in's id in the access token as sid, and keeps it across refreshes", async () => {
    const { env, secret, tokens } = await signedIn();
    const sid = decode(tokens.access_token).sid;
    expect(sid).toMatch(/^[0-9a-f-]{36}$/);
    const family = await env.DB.prepare("SELECT family_id FROM refresh_tokens WHERE id = ?")
      .bind(await sha256Hex(tokens.refresh_token))
      .first<{ family_id: string }>();
    expect(family?.family_id).toBe(sid);
    expect(decode((await json(await refresh(env, secret, tokens.refresh_token))).access_token).sid).toBe(sid);
  });

  it("leaves sid out when the client gets no refresh token", async () => {
    const { env, secret } = await setup({ client: { grantTypes: ["authorization_code"] } });
    expect(decode((await json(await exchange(env, secret))).access_token).sid).toBeUndefined();
  });
});
