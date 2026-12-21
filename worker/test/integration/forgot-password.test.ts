import { beforeEach, describe, expect, it } from "vitest";
import app from "../../src/index";
import { PASSWORD_RESET_COOLDOWN_SECONDS } from "../../src/lib/service";
import { randomToken } from "../../src/lib/secret";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const FORM = "application/x-www-form-urlencoded";
const REDIRECT = "https://app.acme.co/callback";
const OLD_PASSWORD = "the-old-long-password";
const NEW_PASSWORD = "a-brand-new-password";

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

type Sent = {
  from: { name: string; email: string };
  to: string;
  subject: string;
  text: string;
};
let sent: Sent[];
let providerFails = false;
let limitAllows = true;
const limitKeys: string[] = [];

beforeEach(() => {
  sent = [];
  providerFails = false;
  limitAllows = true;
  limitKeys.length = 0;
});

/** Stand-ins for the Cloudflare bindings: the email sender and the rate limiter. */
const MAIL = (): Partial<Env> =>
  ({
    MAIL_FROM: "no-reply@acme.co",
    EMAIL: {
      send: async (message: Sent) => {
        if (providerFails) throw new Error("E_DELIVERY_FAILED");
        sent.push(message);
        return { messageId: "m1" };
      },
    },
    FORGOT_PASSWORD_LIMITER: {
      limit: async ({ key }: { key: string }) => {
        limitKeys.push(key);
        return { success: limitAllows };
      },
    },
  }) as unknown as Partial<Env>;

async function setup(overrides: Partial<Env> = MAIL()) {
  const env = testEnv(overrides);
  await api(env, "/api/realms", { method: "POST", body: { name: "acme", displayName: "Acme Corp" } });
  await api(env, "/api/realms/acme/clients", {
    method: "POST",
    body: { clientId: "web-app", name: "Web app", redirectUris: [REDIRECT] },
  });
  const user = await json<{ id: string }>(
    await api(env, "/api/realms/acme/users", {
      method: "POST",
      body: { email: "mia@acme.co", displayName: "Mia", status: "active", emailVerified: true },
    }),
  );
  await api(env, `/api/realms/acme/users/${user.id}/password`, { method: "POST", body: { password: OLD_PASSWORD } });
  return { env, userId: user.id };
}
const json = async <T = Record<string, any>>(res: Response) => (await res.json()) as T;

const forgotPage = (env: Env, realm = "acme") => app.request(`${ORIGIN}/realms/${realm}/forgot-password`, {}, env);
const forgot = (env: Env, email: string, headers: Record<string, string> = {}) =>
  app.request(
    `${ORIGIN}/realms/acme/forgot-password`,
    { method: "POST", headers: { "content-type": FORM, ...headers }, body: new URLSearchParams({ email }) },
    env,
  );
const linkIn = (mail: Sent) =>
  /http:\/\/idp\.test\/realms\/acme\/password-reset\/[A-Za-z0-9_-]{43}/.exec(mail.text)![0];

const challengeOf = async (verifier: string) =>
  btoa(
    String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

async function loginPage(env: Env) {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: "web-app",
    redirect_uri: REDIRECT,
    scope: "openid",
    code_challenge: await challengeOf(randomToken(32)),
    code_challenge_method: "S256",
  });
  return app.request(`${ORIGIN}/realms/acme/oauth/authorize?${q}`, {}, env);
}

const auditRows = async (env: Env) =>
  (
    await env.DB.prepare(
      "SELECT outcome, reason FROM audit_events WHERE type = 'password_reset.request' ORDER BY rowid",
    ).all()
  ).results as { outcome: string; reason: string | null }[];

describe("the sign-in page", () => {
  it("offers 'Forgot your password?' when email is set up", async () => {
    const { env } = await setup();
    const html = await (await loginPage(env)).text();
    expect(html).toContain('href="/realms/acme/forgot-password"');
    expect(html).toContain("Forgot your password?");
  });

  it("hides the link when email is not set up", async () => {
    const { env } = await setup({});
    expect(await (await loginPage(env)).text()).not.toContain("forgot-password");
  });
});

describe("the forgot-password form", () => {
  it("shows the form, and says so plainly when email is not set up", async () => {
    const a = await setup();
    const page = await forgotPage(a.env);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('name="email"');
    expect((await forgotPage(a.env, "nope")).status).toBe(404);

    const b = await setup({});
    expect((await forgotPage(b.env)).status).toBe(400);
    expect((await forgot(b.env, "mia@acme.co")).status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("emails a working link to an active person, who can then sign in with the new password", async () => {
    const { env } = await setup();
    const res = await forgot(env, "  Mia@Acme.co ");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Check your email");

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      from: { name: "Acme Corp", email: "no-reply@acme.co" },
      to: "mia@acme.co",
    });
    expect(sent[0].subject).toBe("Reset your Acme Corp password");
    const link = linkIn(sent[0]);

    expect((await app.request(link, {}, env)).status).toBe(200);
    const token = link.split("/password-reset/")[1];
    const done = await app.request(
      link,
      {
        method: "POST",
        headers: { "content-type": FORM },
        body: new URLSearchParams({ password: NEW_PASSWORD, confirm: NEW_PASSWORD }),
      },
      env,
    );
    expect(done.status).toBe(200);
    expect((await app.request(`${ORIGIN}/realms/acme/password-reset/${token}`, {}, env)).status).toBe(400); // spent
    expect(await auditRows(env)).toEqual([{ outcome: "success", reason: null }]);
  });

  it("answers identically for unknown, invited, and disabled addresses, and sends nothing to them", async () => {
    const { env } = await setup();
    await api(env, "/api/realms/acme/users", { method: "POST", body: { email: "new@acme.co", status: "invited" } });
    await api(env, "/api/realms/acme/users", { method: "POST", body: { email: "off@acme.co", status: "disabled" } });
    // Every page carries a fresh CSP nonce; apart from that the bodies must match exactly.
    const body = async (res: Response) => (await res.text()).replace(/nonce="[^"]*"/g, 'nonce=""');
    const known = await forgot(env, "mia@acme.co");
    const bodies = [await body(known)];
    for (const email of ["nobody@acme.co", "new@acme.co", "off@acme.co"]) {
      const res = await forgot(env, email);
      expect(res.status).toBe(known.status);
      bodies.push(await body(res));
    }
    expect(new Set(bodies).size).toBe(1); // byte for byte the same page
    expect(sent.map((m) => m.to)).toEqual(["mia@acme.co"]);
    expect((await auditRows(env)).map((r) => r.reason)).toEqual([
      null,
      "unknown_user",
      "user_invited",
      "user_disabled",
    ]);
  });

  it("does not mail the same person again within the cooldown, then does", async () => {
    const { env } = await setup();
    await forgot(env, "mia@acme.co");
    await forgot(env, "mia@acme.co");
    expect(sent).toHaveLength(1);
    expect((await auditRows(env)).map((r) => r.reason)).toEqual([null, "too_soon"]);

    await env.DB.prepare("UPDATE password_resets SET created_at = created_at - ?")
      .bind(PASSWORD_RESET_COOLDOWN_SECONDS + 1)
      .run();
    await forgot(env, "mia@acme.co");
    expect(sent).toHaveLength(2);
    expect(linkIn(sent[1])).not.toBe(linkIn(sent[0]));
    expect((await app.request(linkIn(sent[0]), {}, env)).status).toBe(400); // the older link is dead
    expect((await app.request(linkIn(sent[1]), {}, env)).status).toBe(200);
  });

  it("still gives the same answer when the mail provider fails, and records it", async () => {
    const { env } = await setup();
    providerFails = true;
    const res = await forgot(env, "mia@acme.co");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Check your email");
    expect(await auditRows(env)).toEqual([{ outcome: "failure", reason: "mail_failed" }]);
  });

  it("is rate limited per client IP before anything is looked up, and says nothing about accounts", async () => {
    const { env } = await setup();
    limitAllows = false;
    const res = await forgot(env, "mia@acme.co", { "cf-connecting-ip": "203.0.113.7" });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(limitKeys).toEqual(["forgot:203.0.113.7"]);
    expect(sent).toHaveLength(0);
    expect((await forgot(env, "nobody@acme.co")).status).toBe(429); // the same for an address with no account
    expect((await auditRows(env)).map((r) => r.reason)).toEqual(["rate_limited", "rate_limited"]);

    limitAllows = true;
    expect((await forgot(env, "mia@acme.co", { "cf-connecting-ip": "203.0.113.7" })).status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it("rejects a malformed address, a cross-origin post, and a disabled realm", async () => {
    const { env } = await setup();
    expect((await forgot(env, "not-an-email")).status).toBe(400);
    expect((await forgot(env, "mia@acme.co", { origin: "https://evil.example" })).status).toBe(400);
    await api(env, "/api/realms/acme", { method: "PATCH", body: { status: "disabled" } });
    expect((await forgotPage(env)).status).toBe(403);
    expect((await forgot(env, "mia@acme.co")).status).toBe(403);
    expect(sent).toHaveLength(0);
  });

  it("strips newlines from the subject, whatever the realm's display name contains", async () => {
    const { env } = await setup();
    await api(env, "/api/realms/acme", { method: "PATCH", body: { displayName: "Acme\r\nBcc: evil@x.co" } });
    await forgot(env, "mia@acme.co");
    expect(sent[0].subject).not.toMatch(/[\r\n]/);
  });
});
