import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { signJwt } from "../../src/lib/jwt";
import { bytesToBase64Url } from "../../src/lib/secret";
import { SigningKeyRepository } from "../../src/repositories/signing-keys";
import { base32Decode, hotp, stepAt } from "../../src/lib/totp";
import { ADMIN_EMAIL, ORIGIN, passwordStep, seedAdmin, signIn } from "../support/admin";
import { TEST_SIGNING_KEY_SECRET, testEnv } from "../support/helpers";

const get = (env: Env, path: string, authorization?: string) =>
  app.request(path, { headers: authorization ? { authorization } : {} }, env);
const send = (env: Env, path: string, method: string, authorization: string, body?: unknown) =>
  app.request(
    path,
    {
      method,
      headers: { authorization, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );

/** An environment with one administrator and a valid token for them. */
async function setup() {
  const env = testEnv();
  const id = await seedAdmin(env);
  const { access_token } = await signIn(env);
  return { env, id, bearer: `Bearer ${access_token}`, token: access_token };
}

/** A token signed with a realm's real key, for claims a real sign-in would never produce. */
async function forge(
  env: Env,
  sub: string,
  claims: Record<string, unknown> = {},
  options: { realm?: string; typ?: string } = {},
) {
  const realmId = (await env.DB.prepare("SELECT id FROM realms WHERE name = ?")
    .bind(options.realm ?? "master")
    .first<{ id: string }>())!.id;
  const { kid, key } = await new SigningKeyRepository(env.DB, realmId).signer(TEST_SIGNING_KEY_SECRET);
  const now = Math.floor(Date.now() / 1000);
  // A live sign-in to attach the token to: the one setup() created.
  const sid = (
    await env.DB.prepare("SELECT family_id FROM refresh_tokens WHERE realm_id = ? LIMIT 1")
      .bind(realmId)
      .first<{ family_id: string }>()
  )?.family_id;
  const payload: Record<string, unknown> = {
    iss: `${ORIGIN}/realms/master`,
    sub,
    sid,
    aud: "admin-console",
    client_id: "admin-console",
    iat: now,
    exp: now + 600,
    ...claims,
  };
  for (const [name, value] of Object.entries(payload)) if (value === undefined) delete payload[name];
  return `Bearer ${await signJwt(key, kid, payload, { typ: options.typ ?? "at+jwt" })}`;
}

const protectedRoutes = [
  "/api/me",
  "/api/realms",
  "/api/realms/master",
  "/api/realms/master/users",
  "/api/realms/master/clients",
];

describe("admin API authentication", () => {
  it("answers 401 with a challenge when there is no token", async () => {
    const { env } = await setup();
    for (const path of protectedRoutes) {
      const res = await get(env, path);
      expect(res.status, path).toBe(401);
      expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
      expect(await res.json()).toMatchObject({ error: { code: "unauthorized" } });
    }
    expect(
      (
        await app.request(
          "/api/realms",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: "evil", displayName: "Evil" }),
          },
          env,
        )
      ).status,
    ).toBe(401);
  });

  it("keeps health, the OpenAPI document and the docs public", async () => {
    const env = testEnv();
    for (const path of ["/api/health", "/api/openapi.json", "/api/docs"])
      expect((await get(env, path)).status, path).toBe(200);
  });

  it("runs only the pinned script on the docs page, which shares an origin with sign-in sessions", async () => {
    const res = await get(testEnv(), "/api/docs");
    const csp = res.headers.get("content-security-policy") ?? "";
    const nonce = /script-src 'nonce-([^']+)'(;|$)/.exec(csp)?.[1]; // a nonce and nothing else: no host, no 'unsafe-inline'
    expect(nonce).toBeTruthy();
    expect(csp).toContain("frame-ancestors 'none'");
    const scripts = [...(await res.text()).matchAll(/<script([^>]*)>/g)].map(([, attributes]) => attributes);
    expect(scripts).toHaveLength(2);
    for (const attributes of scripts) expect(attributes).toContain(`nonce="${nonce}"`);
    for (const attributes of scripts.filter((attributes) => attributes!.includes("src=")))
      expect(attributes).toMatch(/integrity="sha384-[A-Za-z0-9+/]{64}"/);
  });

  it("keeps the OAuth pages open, since that is how an administrator signs in", async () => {
    const env = testEnv();
    expect((await get(env, `${ORIGIN}/realms/master/.well-known/openid-configuration`)).status).toBe(200);
  });

  it("accepts a token from a real sign-in and says who it belongs to", async () => {
    const { env, bearer, id } = await setup();
    const me = await get(env, "/api/me", bearer);
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ id, email: ADMIN_EMAIL, displayName: "Test Admin" });
    expect((await get(env, "/api/realms", bearer)).status).toBe(200);
  });

  it("accepts a token minted from a refresh token", async () => {
    const { env } = await setup();
    const { refresh_token } = await signIn(env);
    const res = await app.request(
      `${ORIGIN}/realms/master/oauth/token`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token, client_id: "admin-console" }),
      },
      env,
    );
    expect(res.status).toBe(200);
    const { access_token } = (await res.json()) as { access_token: string };
    expect((await get(env, "/api/me", `Bearer ${access_token}`)).status).toBe(200);
  });

  it.each([
    ["no scheme", "abc"],
    ["wrong scheme", "Basic YWRtaW46YWRtaW4="],
    ["empty bearer", "Bearer "],
    ["not a JWT", "Bearer not-a-jwt"],
    ["three junk parts", "Bearer a.b.c"],
    [
      "alg none",
      `Bearer ${bytesToBase64Url(new TextEncoder().encode('{"alg":"none"}'))}.${bytesToBase64Url(new TextEncoder().encode('{"sub":"x"}'))}.`,
    ],
  ])("rejects a malformed header: %s", async (_name, header) => {
    const { env } = await setup();
    expect((await get(env, "/api/me", header)).status).toBe(401);
  });

  it("rejects a token whose payload was tampered with", async () => {
    const { env, token } = await setup();
    const [header, payload, signature] = token.split(".");
    const edited = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    edited.sub = "00000000-0000-4000-8000-000000000000";
    const forged = `${header}.${bytesToBase64Url(new TextEncoder().encode(JSON.stringify(edited)))}.${signature}`;
    expect((await get(env, "/api/me", `Bearer ${forged}`)).status).toBe(401);
  });

  describe("logout", () => {
    const logout = (env: Env, refreshToken: string) =>
      app.request(
        `${ORIGIN}/realms/master/oauth/revoke`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: refreshToken, client_id: "admin-console" }),
        },
        env,
      );

    it("stops the access token working at once, not when it expires", async () => {
      const { env } = await setup();
      const { access_token, refresh_token } = await signIn(env);
      const bearer = `Bearer ${access_token}`;
      expect((await get(env, "/api/me", bearer)).status).toBe(200);
      expect((await logout(env, refresh_token)).status).toBe(200);
      expect((await get(env, "/api/me", bearer)).status).toBe(401);
      expect((await get(env, "/api/realms", bearer)).status).toBe(401);
    });

    it("signs out only that session, not the administrator's other sign-ins", async () => {
      const { env } = await setup();
      const laptop = await signIn(env);
      const phone = await signIn(env);
      await logout(env, laptop.refresh_token);
      expect((await get(env, "/api/me", `Bearer ${laptop.access_token}`)).status).toBe(401);
      expect((await get(env, "/api/me", `Bearer ${phone.access_token}`)).status).toBe(200);
    });

    it("cannot be undone by refreshing: the revoked refresh token yields nothing", async () => {
      const { env } = await setup();
      const { refresh_token } = await signIn(env);
      await logout(env, refresh_token);
      const res = await app.request(
        `${ORIGIN}/realms/master/oauth/token`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "refresh_token", refresh_token, client_id: "admin-console" }),
        },
        env,
      );
      expect(res.status).toBe(400);
    });
  });

  describe("claims", () => {
    it("accepts a correctly shaped token (the control for the cases below)", async () => {
      const { env, id } = await setup();
      expect((await get(env, "/api/me", await forge(env, id))).status).toBe(200);
    });

    it.each([
      ["expired", { exp: Math.floor(Date.now() / 1000) - 5 }],
      ["no exp", { exp: undefined }],
      ["not valid yet", { nbf: Math.floor(Date.now() / 1000) + 600 }],
      ["wrong issuer", { iss: "https://evil.example/realms/master" }],
      ["other realm's issuer", { iss: `${ORIGIN}/realms/other` }],
      ["wrong audience", { aud: "other-app" }],
      ["wrong client", { client_id: "other-app" }],
      ["no client", { client_id: undefined }],
      ["no subject", { sub: undefined }],
      ["numeric subject", { sub: 7 }],
      ["not tied to a sign-in (no sid)", { sid: undefined }],
      ["tied to a sign-in that does not exist", { sid: crypto.randomUUID() }],
    ])("rejects a token that is %s", async (_name, claims) => {
      const { env, id } = await setup();
      expect((await get(env, "/api/me", await forge(env, id, claims))).status).toBe(401);
    });

    it("rejects an ID token (typ JWT) used as an access token", async () => {
      const { env, id } = await setup();
      expect((await get(env, "/api/me", await forge(env, id, {}, { typ: "JWT" }))).status).toBe(401);
    });

    it("rejects a user that does not exist", async () => {
      const { env } = await setup();
      expect((await get(env, "/api/me", await forge(env, crypto.randomUUID()))).status).toBe(401);
    });

    it("rejects a token signed by another realm's key, even with every claim right", async () => {
      const { env, id } = await setup();
      expect(
        (await send(env, "/api/realms", "POST", await forge(env, id), { name: "other", displayName: "Other" })).status,
      ).toBe(201);
      expect((await get(env, "/api/me", await forge(env, id, {}, { realm: "other" }))).status).toBe(401);
    });

    it("rejects an administrator's token once they are disabled", async () => {
      const { env, id, bearer } = await setup();
      expect((await get(env, "/api/me", bearer)).status).toBe(200);
      await env.DB.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").bind(id).run();
      expect((await get(env, "/api/me", bearer)).status).toBe(401);
    });

    it("rejects a token for a user of another realm, even one with the same id", async () => {
      const { env, bearer } = await setup();
      await send(env, "/api/realms", "POST", bearer, { name: "acme", displayName: "Acme" });
      const created = await send(env, "/api/realms/acme/users", "POST", bearer, {
        email: "mia@acme.co",
        displayName: "Mia",
        status: "active",
      });
      const { id } = (await created.json()) as { id: string };
      expect((await get(env, "/api/me", await forge(env, id))).status).toBe(401);
    });

    it("refuses everything when the signing secret is missing", async () => {
      const { env, bearer } = await setup();
      expect((await get({ ...env, SIGNING_KEY_SECRET: undefined } as Env, "/api/me", bearer)).status).toBe(401);
    });
  });
});

describe("the master realm", () => {
  it("cannot be deleted or disabled", async () => {
    const { env, bearer } = await setup();
    expect((await send(env, "/api/realms/master", "DELETE", bearer)).status).toBe(409);
    expect((await send(env, "/api/realms/master", "PATCH", bearer, { status: "disabled" })).status).toBe(409);
    expect(await (await get(env, "/api/realms/master", bearer)).json()).toMatchObject({ status: "active" });
  });

  it("can require MFA: a password alone no longer signs an administrator in, and a code does", async () => {
    const { env, bearer } = await setup();
    const res = await send(env, "/api/realms/master", "PATCH", bearer, { requireMfa: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ requireMfa: true });
    // Whoever turned it on stays signed in, so they can turn it off again if enrolling fails.
    expect((await get(env, "/api/me", bearer)).status).toBe(200);

    // First sign-in: the password leads to enrollment, not to a code for the console.
    const first = await passwordStep(env);
    expect(first.res.headers.get("location")).toBeNull();
    const page = await first.res.text();
    expect(page).toContain("Set up verification");
    const secret = base32Decode(/id="setup-key">([^<]+)</.exec(page)![1])! as Uint8Array<ArrayBuffer>;
    const step = stepAt(Math.floor(Date.now() / 1000));
    expect((await first.mfa({ kind: "enroll", code: "000000" })).status).toBe(401);
    expect((await first.mfa({ kind: "enroll", code: await hotp(secret, step) })).status).toBe(200);
    const done = await first.mfa({ kind: "continue" });
    expect((await get(env, "/api/me", await first.exchange(done))).status).toBe(200);

    // Every later one: the password leads to the code page.
    const second = await passwordStep(env);
    expect(second.res.headers.get("location")).toBeNull();
    expect((await second.mfa({ kind: "code", code: await hotp(secret, step) })).status).toBe(401); // already used
    const signedIn = await second.mfa({ kind: "code", code: await hotp(secret, step + 1) });
    expect((await get(env, "/api/me", await second.exchange(signedIn))).status).toBe(200);
  });

  it("can still be renamed in display and have its settings tuned", async () => {
    const { env, bearer } = await setup();
    const res = await send(env, "/api/realms/master", "PATCH", bearer, {
      displayName: "Acme Admin",
      accessTokenTtl: 600,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ displayName: "Acme Admin", accessTokenTtl: 600 });
  });

  it("will not lose its last active administrator", async () => {
    const { env, id, bearer } = await setup();
    for (const [method, body] of [
      ["DELETE", undefined],
      ["PATCH", { status: "disabled" }],
      ["PATCH", { status: "invited" }],
    ] as const) {
      const res = await send(env, `/api/realms/master/users/${id}`, method, bearer, body);
      expect(res.status, `${method} ${JSON.stringify(body)}`).toBe(409);
      expect(await res.json()).toMatchObject({ error: { code: "last_admin" } });
    }
    expect((await get(env, "/api/me", bearer)).status).toBe(200);
  });

  it("lets an administrator be disabled or deleted while another stays active", async () => {
    const { env, id, bearer } = await setup();
    const second = (await (
      await send(env, "/api/realms/master/users", "POST", bearer, {
        email: "second@test.example",
        displayName: "Second",
        status: "active",
      })
    ).json()) as { id: string };
    expect(
      (await send(env, `/api/realms/master/users/${second.id}`, "PATCH", bearer, { status: "disabled" })).status,
    ).toBe(200);
    // The second admin is no longer active, so the first is the last one again.
    expect((await send(env, `/api/realms/master/users/${id}`, "DELETE", bearer)).status).toBe(409);
    expect((await send(env, `/api/realms/master/users/${second.id}`, "DELETE", bearer)).status).toBe(204);
  });

  it("applies the last-admin rule only to the master realm", async () => {
    const { env, bearer } = await setup();
    await send(env, "/api/realms", "POST", bearer, { name: "acme", displayName: "Acme" });
    const user = (await (
      await send(env, "/api/realms/acme/users", "POST", bearer, {
        email: "only@acme.co",
        displayName: "Only",
        status: "active",
      })
    ).json()) as { id: string };
    expect((await send(env, `/api/realms/acme/users/${user.id}`, "DELETE", bearer)).status).toBe(204);
  });
});
