import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { randomToken, sha256Hex } from "../../src/lib/secret";
import { ORIGIN, seedAdmin, signIn } from "../support/admin";
import { testEnv } from "../support/helpers";

const PASSWORD = "an-admin-password-12"; // what signIn() in support/admin uses
const FORM = { email: " Owner@Example.com ", password: PASSWORD, confirm: PASSWORD };
const DAY = 86_400;

/** What scripts/setup-link.mjs stores. */
async function link(env: Env, { expiresIn = DAY, realm = "master" } = {}) {
  const token = randomToken(32);
  await env.DB.prepare(
    "INSERT INTO setup_links (id, realm_id, expires_at) SELECT ?, id, strftime('%s', 'now') + ? FROM realms WHERE name = ?",
  )
    .bind(await sha256Hex(token), expiresIn, realm)
    .run();
  return token;
}
const open = (env: Env, token: string) => app.request(`${ORIGIN}/realms/master/setup/${token}`, {}, env);
const submit = (env: Env, token: string, form: Record<string, string> = FORM, headers: Record<string, string> = {}) =>
  app.request(
    `${ORIGIN}/realms/master/setup/${token}`,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(form),
    },
    env,
  );
const users = async (env: Env) =>
  (await env.DB.prepare("SELECT email, status, email_verified FROM users").all()).results.map((row) => ({ ...row }));
const authorize = (env: Env, clientId = "admin-console", realm = "master") =>
  app.request(`${ORIGIN}/realms/${realm}/oauth/authorize?client_id=${clientId}`, {}, env);

describe("first-run setup", () => {
  it("creates an administrator who can sign in to the console and use the API", async () => {
    const env = testEnv();
    const token = await link(env);
    const page = await open(env, token);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(await page.text()).toContain("Create your administrator account");

    const done = await submit(env, token);
    expect(done.status).toBe(200);
    expect(await done.text()).toContain('href="/admin"');
    expect(await users(env)).toEqual([{ email: "owner@example.com", status: "active", email_verified: 1 }]);

    const { access_token } = await signIn(env, "owner@example.com");
    const headers = { authorization: `Bearer ${access_token}` };
    const me = await app.request(`${ORIGIN}/api/me`, { headers }, env);
    expect(await me.json()).toMatchObject({ email: "owner@example.com" });
    const log = await app.request(`${ORIGIN}/api/realms/master/events?type=setup.complete`, { headers }, env);
    expect(await log.json()).toMatchObject({ total: 1, events: [{ actorEmail: "owner@example.com" }] });
  });

  it("works once", async () => {
    const env = testEnv();
    const token = await link(env);
    await submit(env, token);
    expect((await open(env, token)).status).toBe(400);
    expect((await submit(env, token, { ...FORM, email: "second@example.com" })).status).toBe(400);
    expect(await users(env)).toHaveLength(1);
  });

  it("creates one administrator when the form is sent several times at once", async () => {
    const env = testEnv();
    const token = await link(env);
    const answers = await Promise.all(
      Array.from({ length: 5 }, (_, i) => submit(env, token, { ...FORM, email: `admin${i}@example.com` })),
    );
    expect(answers.map((res) => res.status).sort()).toEqual([200, 400, 400, 400, 400]);
    expect(await users(env)).toHaveLength(1);
  });

  it("refuses an unknown, expired or other realm's link, and any link once master has a user", async () => {
    const env = testEnv();
    expect((await submit(env, randomToken(32))).status).toBe(400);
    expect((await submit(env, await link(env, { expiresIn: -1 }))).status).toBe(400);
    await env.DB.prepare("INSERT INTO realms (id, name, display_name) VALUES ('r-acme', 'acme', 'Acme')").run();
    expect((await submit(env, await link(env, { realm: "acme" }))).status).toBe(400);
    expect(await users(env)).toEqual([]);

    const live = await link(env);
    await seedAdmin(env);
    expect((await open(env, live)).status).toBe(400);
    expect((await submit(env, live)).status).toBe(400);
    expect(await users(env)).toHaveLength(1);
  });

  it("refuses a form from another site", async () => {
    const env = testEnv();
    const token = await link(env);
    expect((await submit(env, token, FORM, { origin: "https://evil.example" })).status).toBe(400);
    expect(await users(env)).toEqual([]);
  });

  it.each([
    ["a bad email", { ...FORM, email: "nope" }, "valid email"],
    ["a short password", { ...FORM, password: "short", confirm: "short" }, "at least 12"],
    ["passwords that differ", { ...FORM, confirm: "something-else-12" }, "match"],
  ])("explains %s and keeps the link", async (_, form, message) => {
    const env = testEnv();
    const token = await link(env);
    const res = await submit(env, token, form);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain(message);
    expect((await submit(env, token)).status).toBe(200);
  });

  it("says when SIGNING_KEY_SECRET is missing, and keeps the link", async () => {
    const env = testEnv({ SIGNING_KEY_SECRET: "" });
    const token = await link(env);
    const res = await open(env, token);
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("SIGNING_KEY_SECRET");
    expect((await submit(env, token)).status).toBe(503);
    expect(await users(env)).toEqual([]);
  });
});

describe("the console before setup", () => {
  it("says where to find the setup link instead of Unknown application", async () => {
    const env = testEnv();
    const text = await (await authorize(env)).text();
    expect(text).toContain("Finish setting up Authflared");
    expect(text).toContain(`npm run setup-link -- ${ORIGIN}`);
    expect(text).not.toContain("Unknown application");
  });

  it("still calls other clients unknown, and stops once there is an administrator", async () => {
    const env = testEnv();
    expect(await (await authorize(env, "other")).text()).toContain("Unknown application");
    await seedAdmin(env);
    await env.DB.prepare("DELETE FROM clients").run();
    expect(await (await authorize(env)).text()).toContain("Unknown application");
  });
});
