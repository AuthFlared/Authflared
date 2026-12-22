import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../src/index";
import { rotateDueSigningKeys } from "../../src/lib/key-rotation";
import { verifyJwtWithKeys, type PublicJwk } from "../../src/lib/jwt";
import { adminHeaders, signIn } from "../support/admin";
import { testEnv } from "../support/helpers";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = new Date("2026-06-01T12:00:00Z").getTime();

// Only the clock is faked: real timers keep WebCrypto and the database working.
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: START }));
afterEach(() => void vi.useRealTimers());
const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);

const call = async (env: Env, headers: Record<string, string>, path: string, method = "GET", body?: unknown) => {
  const res = await app.request(
    path,
    {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};

/** Realm acme with a service account that can get tokens. */
async function setup() {
  const env = testEnv();
  const headers = await adminHeaders(env);
  const realm = (await call(env, headers, "/api/realms", "POST", { name: "acme", displayName: "Acme" })).body;
  const { client, secret } = (
    await call(env, headers, "/api/realms/acme/clients", "POST", {
      clientId: "billing",
      name: "Billing",
      grantTypes: ["client_credentials"],
    })
  ).body;
  await call(env, headers, `/api/realms/acme/clients/${client.id}/service-scopes`, "PUT", {
    scopes: ["permissions:read"],
  });
  const token = async () => {
    const res = await app.request(
      "http://localhost/realms/acme/oauth/token",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: "billing",
          client_secret: secret,
          scope: "permissions:read",
        }),
      },
      env,
    );
    return ((await res.json()) as { access_token: string }).access_token;
  };
  const jwks = async () =>
    ((await (await app.request("/realms/acme/oauth/jwks", {}, env)).json()) as { keys: PublicJwk[] }).keys;
  // What the admin's own token cannot do once the clock moves, the repositories can: a fresh sign-in each time.
  const admin = async () => ({ authorization: `Bearer ${(await signIn(env)).access_token}` });
  return { env, headers, realm, token, jwks, admin };
}
const kidOf = (jwt: string) => JSON.parse(atob(jwt.split(".")[0].replace(/-/g, "+").replace(/_/g, "/"))).kid as string;
const accepted = async (jwt: string, keys: PublicJwk[]) => (await verifyJwtWithKeys(jwt, keys)) !== null;

describe("rotating a signing key", () => {
  it("publishes the new key first, signs with it 10 minutes later, and keeps the old one until its tokens expired", async () => {
    const { env, headers, token, jwks } = await setup();
    const before = await token();
    const old = kidOf(before);
    const rotated = await call(env, headers, "/api/realms/acme/signing-keys/rotate", "POST");
    expect(rotated.status).toBe(201);
    expect(rotated.body).toMatchObject({ status: "waiting", signsUntil: null, removedAt: null });
    const next = rotated.body.id;
    expect(next).not.toBe(old);

    // Published at once, but the old key still signs, and is listed first for clients that read only one.
    expect((await jwks()).map((key) => key.kid)).toEqual([old, next]);
    wait(9 * MINUTE);
    expect(kidOf(await token())).toBe(old);

    wait(1 * MINUTE);
    const after = await token();
    expect(kidOf(after)).toBe(next);
    expect((await jwks()).map((key) => key.kid)).toEqual([next, old]);
    expect(await accepted(before, await jwks())).toBe(true);

    // The longest token lives a day; the old key outlasts it, then goes.
    wait(DAY);
    expect((await jwks()).map((key) => key.kid)).toEqual([next, old]);
    wait(HOUR);
    expect((await jwks()).map((key) => key.kid)).toEqual([next]);
    expect(await accepted(before, await jwks())).toBe(false);
  });

  it("lets only one of two administrators rotating at once win", async () => {
    const { env, headers, token, jwks } = await setup();
    const old = kidOf(await token());
    const results = await Promise.all(
      Array.from({ length: 4 }, () => call(env, headers, "/api/realms/acme/signing-keys/rotate", "POST")),
    );
    expect(results.map((result) => result.status).sort()).toEqual([201, 409, 409, 409]);
    expect(await jwks()).toHaveLength(2);
    expect(kidOf(await token())).toBe(old);
    expect((await call(env, headers, "/api/realms/acme/signing-keys/rotate", "POST")).body.error.code).toBe(
      "rotation_in_progress",
    );
  });

  it("can rotate again once the new key signs", async () => {
    const { env, headers, token, jwks } = await setup();
    await token();
    await call(env, headers, "/api/realms/acme/signing-keys/rotate", "POST");
    wait(10 * MINUTE);
    const second = await call(env, headers, "/api/realms/acme/signing-keys/rotate", "POST");
    expect(second.status).toBe(201);
    expect(await jwks()).toHaveLength(3);
    wait(10 * MINUTE);
    expect(kidOf(await token())).toBe(second.body.id);
  });

  it("does not touch another realm's keys", async () => {
    const { env, headers, jwks } = await setup();
    await call(env, headers, "/api/realms", "POST", { name: "other", displayName: "Other" });
    const theirs = async () =>
      ((await (await app.request("/realms/other/oauth/jwks", {}, env)).json()) as { keys: PublicJwk[] }).keys;
    const [ours, before] = [await jwks(), await theirs()];
    await call(env, headers, "/api/realms/acme/signing-keys/replace", "POST");
    await call(env, headers, "/api/realms/acme/signing-keys/rotate", "POST");
    expect(await theirs()).toEqual(before);
    expect((await jwks()).map((key) => key.kid)).not.toContain(ours[0].kid);
  });
});

describe("replacing a leaked key", () => {
  it("signs with a new key at once and stops accepting every older one, a waiting one included", async () => {
    const { env, headers, token, jwks } = await setup();
    const leaked = await token();
    const resolve = (bearer: string) =>
      app.request(
        "http://localhost/realms/acme/permissions/resolve",
        { method: "POST", headers: { authorization: `Bearer ${bearer}` }, body: JSON.stringify({ roles: [] }) },
        env,
      );
    expect((await resolve(leaked)).status).toBe(200);
    await call(env, headers, "/api/realms/acme/signing-keys/rotate", "POST");
    const { status, body } = await call(env, headers, "/api/realms/acme/signing-keys/replace", "POST");
    expect(status).toBe(201);
    expect(body.status).toBe("signing");
    expect((await jwks()).map((key) => key.kid)).toEqual([body.id]);
    expect((await resolve(leaked)).status).toBe(401);
    const fresh = await token();
    expect(kidOf(fresh)).toBe(body.id);
    expect((await resolve(fresh)).status).toBe(200);
  });

  it("in master, ends admin access tokens but not the sign-in: the refresh token gets a new one", async () => {
    const { env } = await setup();
    const tokens = await signIn(env);
    const mine = { authorization: `Bearer ${tokens.access_token}` };
    expect((await call(env, mine, "/api/realms/master/signing-keys/replace", "POST")).status).toBe(201);
    expect((await call(env, mine, "/api/me")).status).toBe(401);
    const res = await app.request(
      "http://localhost/realms/master/oauth/token",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          client_id: "admin-console",
        }),
      },
      env,
    );
    const { access_token } = (await res.json()) as { access_token: string };
    expect((await call(env, { authorization: `Bearer ${access_token}` }, "/api/me")).status).toBe(200);
  });
});

describe("the admin API", () => {
  it("lists keys with their status and never the private half", async () => {
    const { env, headers, token } = await setup();
    expect((await call(env, headers, "/api/realms/acme/signing-keys")).body).toEqual({ signingKeys: [], total: 0 });
    await token();
    await call(env, headers, "/api/realms/acme/signing-keys/rotate", "POST");
    const { body } = await call(env, headers, "/api/realms/acme/signing-keys");
    expect(body.total).toBe(2);
    expect(body.signingKeys.map((key: any) => key.status)).toEqual(["waiting", "signing"]);
    expect(body.signingKeys[1]).toMatchObject({
      signsUntil: new Date(START + 10 * MINUTE).toISOString(),
      removedAt: new Date(START + 10 * MINUTE + 25 * HOUR).toISOString(),
    });
    expect(JSON.stringify(body)).not.toMatch(/private|jwk/i);
    expect((await call(env, headers, "/api/realms/acme/signing-keys?limit=1&offset=1")).body).toMatchObject({
      total: 2,
      signingKeys: [{ status: "signing" }],
    });
  });

  it("records who rotated or replaced, and a refused attempt", async () => {
    const { env, headers } = await setup();
    const { body } = await call(env, headers, "/api/realms/acme/signing-keys/rotate", "POST");
    await call(env, headers, "/api/realms/acme/signing-keys/rotate", "POST");
    await call(env, headers, "/api/realms/acme/signing-keys/replace", "POST");
    const events = (await call(env, headers, "/api/realms/acme/events?category=admin&search=signing_key")).body.events;
    expect(events).toHaveLength(3);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "signing_key.rotate", outcome: "success", targetId: body.id }),
        expect.objectContaining({ outcome: "failure", reason: "rotation_in_progress" }),
        expect.objectContaining({ type: "signing_key.replace", actorEmail: "admin@test.example" }),
      ]),
    );
  });

  it("needs an administrator, an existing realm and the server secret", async () => {
    const { env, headers } = await setup();
    for (const path of ["", "/rotate", "/replace"])
      expect((await call(env, {}, `/api/realms/acme/signing-keys${path}`, path ? "POST" : "GET")).status).toBe(401);
    expect((await call(env, headers, "/api/realms/nope/signing-keys/rotate", "POST")).status).toBe(404);
  });
});

describe("automatic rotation", () => {
  const run = (env: Env) => rotateDueSigningKeys(env);

  it("rotates a realm that asked for it once the days have passed, and records it", async () => {
    const { env, headers, token, jwks, admin } = await setup();
    await call(env, headers, "/api/realms/acme", "PATCH", { signingKeyRotationDays: 30 });
    const old = kidOf(await token());
    wait(29 * DAY);
    await run(env);
    expect(await jwks()).toHaveLength(1);
    wait(1 * DAY);
    await run(env);
    await run(env); // a second run the same day changes nothing
    expect(await jwks()).toHaveLength(2);
    wait(10 * MINUTE);
    expect(kidOf(await token())).not.toBe(old);
    const { events } = (await call(env, await admin(), "/api/realms/acme/events?search=signing_key")).body;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorId: null, details: { automatic: true } });
  });

  it("leaves other realms alone, and deletes removed keys everywhere", async () => {
    const { env, headers, realm, token, jwks } = await setup();
    await token();
    await call(env, headers, "/api/realms/acme/signing-keys/rotate", "POST");
    const rows = async () =>
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM signing_keys WHERE realm_id = ?")
        .bind(realm.id)
        .first<{ n: number }>())!.n;
    wait(26 * HOUR);
    expect(await rows()).toBe(2);
    await run(env);
    expect(await rows()).toBe(1);
    wait(400 * DAY);
    await run(env);
    expect(await jwks()).toHaveLength(1);
  });

  it("does not create a key for a realm that never needed one, and refuses odd intervals", async () => {
    const { env, headers, realm } = await setup();
    await call(env, headers, "/api/realms/acme", "PATCH", { signingKeyRotationDays: 7 });
    wait(30 * DAY);
    await run(env);
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM signing_keys WHERE realm_id = ?")
      .bind(realm.id)
      .first();
    expect(row).toEqual({ n: 0 });
    vi.setSystemTime(START);
    for (const signingKeyRotationDays of [0, 6, 366, 1.5, "30"])
      expect((await call(env, headers, "/api/realms/acme", "PATCH", { signingKeyRotationDays })).status).toBe(422);
  });
});
