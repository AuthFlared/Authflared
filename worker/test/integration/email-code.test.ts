import { beforeEach, describe, expect, it } from "vitest";
import app from "../../src/index";
import { EMAIL_CODE_MAX_FAILURES, EMAIL_CODE_MAX_SENDS } from "../../src/lib/email-code";
import { randomToken } from "../../src/lib/secret";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const REDIRECT = "https://app.acme.co/callback";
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

type Sent = { to: string; subject: string; text: string };
let sent: Sent[];
let limitAllows = true;
beforeEach(() => {
  sent = [];
  limitAllows = true;
});
const MAIL = (): Partial<Env> =>
  ({
    MAIL_FROM: "no-reply@acme.co",
    EMAIL: { send: async (m: Sent) => void sent.push(m) },
    FORGOT_PASSWORD_LIMITER: { limit: async () => ({ success: limitAllows }) },
  }) as unknown as Partial<Env>;

async function setup(
  options: { methods?: string[]; requireMfa?: boolean; overrides?: Partial<Env>; status?: "active" | "disabled" } = {},
) {
  const env = testEnv(options.overrides ?? MAIL());
  await api(env, "/api/realms", {
    method: "POST",
    body: {
      name: "acme",
      displayName: "Acme Corp",
      loginMethods: options.methods ?? ["password", "email_otp"],
      requireMfa: options.requireMfa ?? false,
    },
  });
  await api(env, "/api/realms/acme/clients", {
    method: "POST",
    body: { clientId: "web-app", name: "Web app", redirectUris: [REDIRECT] },
  });
  const user = await json<{ id: string }>(
    await api(env, "/api/realms/acme/users", {
      method: "POST",
      body: { email: EMAIL, displayName: "Mia", status: options.status ?? "active" },
    }),
  );
  return { env, userId: user.id };
}

const challenge = async () => {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(randomToken(32))));
  return btoa(String.fromCharCode(...digest))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};
const tokenOf = (res: Response) => /af_login=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1] ?? "";

async function openSignIn(env: Env) {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: "web-app",
    redirect_uri: REDIRECT,
    scope: "openid",
    state: "s1",
    code_challenge: await challenge(),
    code_challenge_method: "S256",
  });
  const page = await app.request(`${ORIGIN}/realms/acme/oauth/authorize?${query}`, {}, env);
  return { token: tokenOf(page), html: await page.text() };
}

const post = (
  env: Env,
  path: "email-code" | "email-code/verify",
  fields: Record<string, string>,
  options: { cookie?: string | null; origin?: string } = {},
) =>
  app.request(
    `${ORIGIN}/realms/acme/oauth/${path}`,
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
const send = (env: Env, token: string, email = EMAIL) => post(env, "email-code", { session: token, email });
const verify = (env: Env, token: string, code: string) => post(env, "email-code/verify", { session: token, code });
const codeInMail = (m: Sent | undefined) => /^\d{6}$/m.exec(m?.text ?? "")?.[0] ?? "";
const wrongCode = (real: string) => (real === "000000" ? "111111" : "000000");
/** Pretend the resend cooldown has passed. */
const ageCode = (env: Env, seconds = 120) =>
  env.DB.prepare("UPDATE email_codes SET last_sent_at = last_sent_at - ?").bind(seconds).run();
const row = (env: Env) => env.DB.prepare("SELECT * FROM email_codes").first<Record<string, any>>();

describe("the sign-in page", () => {
  it("offers the button only when the realm turned it on and email can be sent", async () => {
    const on = await setup();
    expect((await openSignIn(on.env)).html).toContain("Email me a sign-in code");
    const off = await setup({ methods: ["password"] });
    expect((await openSignIn(off.env)).html).not.toContain("Email me a sign-in code");
    const noMail = await setup({ overrides: {} });
    expect((await openSignIn(noMail.env)).html).not.toContain("Email me a sign-in code");
  });
});

describe("signing in with an emailed code", () => {
  it("sends a code, then redirects to the application with an authorization code, once", async () => {
    const { env } = await setup();
    const { token } = await openSignIn(env);
    const res = await send(env, token);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Check your email");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(EMAIL);
    const code = codeInMail(sent[0]);
    expect(code).toMatch(/^\d{6}$/);
    expect(sent[0]!.subject).toContain(code);

    const ok = await verify(env, token, code);
    expect(ok.status).toBe(302);
    const target = new URL(ok.headers.get("location")!);
    expect(`${target.origin}${target.pathname}`).toBe(REDIRECT);
    expect(target.searchParams.get("code")).toBeTruthy();
    expect(target.searchParams.get("state")).toBe("s1");

    // The attempt is over: the same code cannot be used again.
    expect((await verify(env, token, code)).status).toBe(400);
  });

  it("accepts the code with a space in the middle", async () => {
    const { env } = await setup();
    const { token } = await openSignIn(env);
    await send(env, token);
    const code = codeInMail(sent[0]);
    expect((await verify(env, token, `${code.slice(0, 3)} ${code.slice(3)}`)).status).toBe(302);
  });

  it("stores only a keyed hash of the code", async () => {
    const { env } = await setup();
    const { token } = await openSignIn(env);
    await send(env, token);
    const code = codeInMail(sent[0]);
    const stored = (await row(env))!;
    expect(JSON.stringify(stored)).not.toContain(code);
    expect(stored.code_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("an unknown address gets the same page, no email, and a code that can never work", async () => {
    const { env } = await setup();
    const { token } = await openSignIn(env);
    const normalise = (html: string, session: string, email: string) =>
      html
        .replaceAll(session, "SESSION")
        .replaceAll(email, "EMAIL")
        .replace(/nonce="[^"]+"/g, 'nonce="N"');
    const known = normalise(await (await send(env, token)).text(), token, EMAIL);
    const other = await openSignIn(env);
    sent.length = 0;
    const unknown = await send(env, other.token, "nobody@acme.co");
    expect(unknown.status).toBe(200);
    expect(sent).toHaveLength(0);
    // Identical page: nothing in it tells a registered address from an unregistered one.
    const got = normalise(await unknown.text(), other.token, "nobody@acme.co");
    expect(got).toBe(known);
    const bad = await verify(env, other.token, "123456");
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("wrong or has expired");
  });

  it("sends nothing to a disabled user, and says the same thing", async () => {
    const { env } = await setup({ status: "disabled" });
    const { token } = await openSignIn(env);
    const res = await send(env, token);
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(0);
    expect((await verify(env, token, "123456")).status).toBe(400);
  });

  it("a wrong code is refused, and after the limit even the right code is dead until a new one is sent", async () => {
    const { env } = await setup();
    const { token } = await openSignIn(env);
    await send(env, token);
    const real = codeInMail(sent[0]);
    for (let i = 0; i < EMAIL_CODE_MAX_FAILURES; i++)
      expect((await verify(env, token, wrongCode(real))).status).toBe(400);
    expect((await verify(env, token, real)).status).toBe(400); // too many guesses: the real code no longer counts

    // Those guesses also locked the account, so no new code is sent until the lock ends.
    await ageCode(env);
    expect((await send(env, token)).status).toBe(200);
    expect(sent).toHaveLength(1);
    await env.DB.prepare("UPDATE users SET locked_until = 1").run();

    await ageCode(env);
    expect((await send(env, token)).status).toBe(200);
    expect(sent).toHaveLength(2);
    const fresh = codeInMail(sent[1]);
    expect((await verify(env, token, real)).status).toBe(400); // the old code was replaced
    expect((await verify(env, token, fresh)).status).toBe(302);
  });

  it("shares one budget of guesses across every sign-in started for the account", async () => {
    const { env } = await setup();
    const attempts = [];
    for (let i = 0; i < 4; i++) {
      const { token } = await openSignIn(env);
      await send(env, token);
      attempts.push({ token, code: codeInMail(sent[i]) });
    }
    await Promise.all(
      attempts.slice(0, 3).flatMap(({ token, code }) => [1, 2, 3].map(() => verify(env, token, wrongCode(code)))),
    );
    const wrong = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE reason = 'wrong_code'").first();
    expect(wrong).toEqual({ n: 5 });
    // Even the right code on an untouched sign-in is refused, with the same page as a wrong one.
    const last = await verify(env, attempts[3]!.token, attempts[3]!.code);
    expect(last.status).toBe(400);
    expect(await last.text()).toContain("wrong or has expired");
  });

  it("refuses an immediate resend and stops resending after the limit", async () => {
    const { env } = await setup();
    const { token } = await openSignIn(env);
    await send(env, token);
    const again = await send(env, token);
    expect(await again.text()).toContain("a moment ago");
    expect(sent).toHaveLength(1);
    for (let i = 1; i < EMAIL_CODE_MAX_SENDS; i++) {
      await ageCode(env);
      await send(env, token);
    }
    expect(sent).toHaveLength(EMAIL_CODE_MAX_SENDS);
    await ageCode(env);
    expect((await send(env, token)).status).toBe(429);
    expect(sent).toHaveLength(EMAIL_CODE_MAX_SENDS);
  });

  it("a code expires", async () => {
    const { env } = await setup();
    const { token } = await openSignIn(env);
    await send(env, token);
    await env.DB.prepare("UPDATE email_codes SET expires_at = expires_at - 3600").run();
    expect((await verify(env, token, codeInMail(sent[0]))).status).toBe(400);
  });

  it("a code only works for the sign-in attempt it was sent for", async () => {
    const { env } = await setup();
    const a = await openSignIn(env);
    const b = await openSignIn(env);
    await send(env, a.token);
    await send(env, b.token);
    expect((await verify(env, b.token, codeInMail(sent[0]))).status).toBe(400); // A's code on B's attempt
    expect((await verify(env, a.token, codeInMail(sent[0]))).status).toBe(302);
  });

  it("refuses a missing or mismatched session cookie and a cross-origin post", async () => {
    const { env } = await setup();
    const { token } = await openSignIn(env);
    expect((await post(env, "email-code", { session: token, email: EMAIL }, { cookie: null })).status).toBe(400);
    expect((await post(env, "email-code", { session: token, email: EMAIL }, { cookie: "other" })).status).toBe(400);
    expect(
      (await post(env, "email-code", { session: token, email: EMAIL }, { origin: "https://evil.example" })).status,
    ).toBe(400);
    expect(sent).toHaveLength(0);
    await send(env, token);
    expect(
      (await post(env, "email-code/verify", { session: token, code: codeInMail(sent[0]) }, { cookie: null })).status,
    ).toBe(400);
  });

  it("rejects a malformed address without sending, and malformed codes without spending a guess", async () => {
    const { env } = await setup();
    const { token } = await openSignIn(env);
    expect((await send(env, token, "not-an-email")).status).toBe(400);
    expect(sent).toHaveLength(0);
    await send(env, token);
    for (const bad of ["", "12345", "1234567", "abcdef"]) expect((await verify(env, token, bad)).status).toBe(400);
    expect((await row(env))!.failures).toBe(0);
  });

  it("is not available in a realm that has not turned it on, or without email", async () => {
    const off = await setup({ methods: ["password"] });
    const a = await openSignIn(off.env);
    expect((await send(off.env, a.token)).status).toBe(404);
    expect((await verify(off.env, a.token, "123456")).status).toBe(404);
    const noMail = await setup({ overrides: {} });
    const b = await openSignIn(noMail.env);
    expect((await send(noMail.env, b.token)).status).toBe(404);
  });

  it("is rate limited per address and per IP", async () => {
    const { env } = await setup();
    const { token } = await openSignIn(env);
    limitAllows = false;
    expect((await send(env, token)).status).toBe(429);
    expect(sent).toHaveLength(0);
  });

  it("still asks for the second step when the realm requires MFA", async () => {
    const { env } = await setup({ requireMfa: true });
    const { token } = await openSignIn(env);
    await send(env, token);
    const res = await verify(env, token, codeInMail(sent[0]));
    expect(res.status).toBe(200); // not a redirect: no authorization code until the second factor
    expect(await res.text()).toContain("Set up verification");
    expect(res.headers.get("location")).toBeNull();
  });

  it("does not sign in a user who was disabled after the code was sent", async () => {
    const { env, userId } = await setup();
    const { token } = await openSignIn(env);
    await send(env, token);
    await api(env, `/api/realms/acme/users/${userId}`, { method: "PATCH", body: { status: "disabled" } });
    expect((await verify(env, token, codeInMail(sent[0]))).status).toBe(400);
  });

  it("writes the attempts to the audit log without the code", async () => {
    const { env } = await setup();
    const { token } = await openSignIn(env);
    await send(env, token);
    const code = codeInMail(sent[0]);
    await verify(env, token, wrongCode(code));
    await verify(env, token, code);
    const events = await env.DB.prepare("SELECT type, outcome, reason, details FROM audit_events ORDER BY rowid").all<
      Record<string, any>
    >();
    const types = events.results.map((e) => `${e.type}:${e.outcome}:${e.reason ?? ""}`);
    expect(types).toContain("email_code.send:success:");
    expect(types).toContain("login:failure:wrong_code");
    expect(types).toContain("login:success:");
    expect(JSON.stringify(events.results)).not.toContain(code);
  });
});
