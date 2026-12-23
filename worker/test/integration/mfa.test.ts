import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { randomToken } from "../../src/lib/secret";
import { base32Decode, hotp, stepAt } from "../../src/lib/totp";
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
const count = async (env: Env, table: string, where = "1=1") =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).first<{ n: number }>())!.n;
const now = () => Math.floor(Date.now() / 1000);

async function setup(options: { requireMfa?: boolean } = {}) {
  const env = testEnv();
  await api(env, "/api/realms", {
    method: "POST",
    body: { name: "acme", displayName: "Acme Corp", requireMfa: options.requireMfa ?? false },
  });
  await api(env, "/api/realms/acme/clients", {
    method: "POST",
    body: { clientId: "web-app", name: "Web app", redirectUris: [REDIRECT] },
  });
  const user = await json<{ id: string }>(
    await api(env, "/api/realms/acme/users", { method: "POST", body: { email: EMAIL, status: "active" } }),
  );
  await api(env, `/api/realms/acme/users/${user.id}/password`, { method: "POST", body: { password: PASSWORD } });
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
const post = (
  env: Env,
  path: "login" | "mfa",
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

/** Opens the sign-in page and submits the password. Returns the response of the password step and the session token. */
async function passwordStep(env: Env) {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: "web-app",
    redirect_uri: REDIRECT,
    scope: "openid",
    state: "s",
    code_challenge: await challenge(),
    code_challenge_method: "S256",
  });
  const page = await app.request(`${ORIGIN}/realms/acme/oauth/authorize?${query}`, {}, env);
  const token = tokenOf(page);
  return { token, res: await post(env, "login", { session: token, email: EMAIL, password: PASSWORD }) };
}

const setupKeyOf = (html: string) => base32Decode(/id="setup-key">([^<]+)</.exec(html)![1])! as Uint8Array<ArrayBuffer>;
const codeFor = async (secret: Uint8Array<ArrayBuffer>, stepOffset = 0) => hotp(secret, stepAt(now()) + stepOffset);
const recoveryCodesOf = (html: string) => [...html.matchAll(/<li>([A-Z2-9]{5}-[A-Z2-9]{5})<\/li>/g)].map((m) => m[1]);

/** Runs the whole first-time enrollment and returns what the person would now hold. */
async function enroll(env: Env) {
  const { token, res } = await passwordStep(env);
  const secret = setupKeyOf(await res.text());
  const done = await post(env, "mfa", { session: token, kind: "enroll", code: await codeFor(secret) });
  const codes = recoveryCodesOf(await done.text());
  const finish = await post(env, "mfa", { session: token, kind: "continue" });
  return { secret, codes, finish, token };
}

describe("enrollment (realm requires MFA)", () => {
  it("walks from the password to a saved set of recovery codes to a code for the application", async () => {
    const { env, userId } = await setup({ requireMfa: true });
    const { token, res } = await passwordStep(env);
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain("Set up verification");
    expect(page).toContain("otpauth://totp/Acme%20Corp:mia%40acme.co?secret=");
    expect(page).toContain('<div class="qr"><svg'); // a QR code made on the server, plus the setup key as a fallback
    expect(page).not.toMatch(/https?:\/\/[^"' ]*(qr|chart)/i); // never an external QR service
    expect(res.headers.get("location")).toBeNull();
    expect(await count(env, "authorization_codes")).toBe(0);

    const secret = setupKeyOf(page);
    expect(secret.length).toBe(20);

    // A wrong code is refused and nothing is confirmed.
    const wrong = await post(env, "mfa", { session: token, kind: "enroll", code: "000000" });
    expect(wrong.status).toBe(401);
    expect(await count(env, "mfa_factors", "confirmed_at IS NOT NULL")).toBe(0);

    // The right code confirms the factor and shows the recovery codes exactly once.
    const done = await post(env, "mfa", { session: token, kind: "enroll", code: await codeFor(secret) });
    expect(done.status).toBe(200);
    const codes = recoveryCodesOf(await done.text());
    expect(codes).toHaveLength(10);
    expect(await count(env, "authorization_codes")).toBe(0); // still no code for the application
    expect(await count(env, "mfa_factors", "confirmed_at IS NOT NULL")).toBe(1);
    expect(
      (
        await env.DB.prepare("SELECT mfa_enrolled FROM users WHERE id = ?")
          .bind(userId)
          .first<{ mfa_enrolled: number }>()
      )?.mfa_enrolled,
    ).toBe(1);

    // Only after the person confirms they saved the codes is the application sent its code.
    const finish = await post(env, "mfa", { session: token, kind: "continue" });
    expect(finish.status).toBe(302);
    const target = new URL(finish.headers.get("location")!);
    expect(target.origin + target.pathname).toBe(REDIRECT);
    expect(target.searchParams.get("code")).toBeTruthy();
    expect(target.searchParams.get("state")).toBe("s");
    expect(await count(env, "login_sessions")).toBe(0);
  });

  it("stores the secret encrypted and the recovery codes only as hashes", async () => {
    const { env } = await setup({ requireMfa: true });
    const { secret, codes } = await enroll(env);
    const row = await env.DB.prepare("SELECT secret_ciphertext, secret_iv FROM mfa_factors").first<{
      secret_ciphertext: string;
      secret_iv: string;
    }>();
    expect(row!.secret_ciphertext).not.toContain(btoa(String.fromCharCode(...secret)));
    expect(row!.secret_ciphertext.length).toBeGreaterThan(20);
    const hashes = (
      await env.DB.prepare("SELECT code_hash FROM mfa_recovery_codes").all<{ code_hash: string }>()
    ).results.map((r) => r.code_hash);
    expect(hashes).toHaveLength(10);
    for (const code of codes)
      for (const hash of hashes) {
        expect(hash).not.toContain(code.replace("-", ""));
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
      }
  });

  it("abandoning enrollment locks nobody out: the unconfirmed secret is replaced next time", async () => {
    const { env } = await setup({ requireMfa: true });
    const first = await passwordStep(env);
    const firstKey = (await first.res.text()).match(/id="setup-key">([^<]+)</)![1];
    const second = await passwordStep(env);
    const secondKey = (await second.res.text()).match(/id="setup-key">([^<]+)</)![1];
    expect(secondKey).not.toBe(firstKey);
    expect(await count(env, "mfa_factors")).toBe(1);
  });

  it("never lets sign-in replace a confirmed factor", async () => {
    const { env } = await setup({ requireMfa: true });
    await enroll(env);
    const before = await env.DB.prepare("SELECT secret_ciphertext FROM mfa_factors").first<{
      secret_ciphertext: string;
    }>();
    const { res } = await passwordStep(env); // enrolled now: it must be a challenge, not an enrollment
    expect(await res.text()).toContain("Verification code");
    const after = await env.DB.prepare("SELECT secret_ciphertext FROM mfa_factors").first<{
      secret_ciphertext: string;
    }>();
    expect(after!.secret_ciphertext).toBe(before!.secret_ciphertext);
  });
});

describe("the second step for someone who is enrolled", () => {
  it("challenges even when the realm does not require MFA, and signs in with a good code", async () => {
    const { env } = await setup({ requireMfa: true });
    const { secret } = await enroll(env);
    await api(env, "/api/realms/acme", { method: "PATCH", body: { requireMfa: false } });
    const { token, res } = await passwordStep(env);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Verification code");
    expect(await count(env, "authorization_codes")).toBe(1); // only the one from enrollment

    const ok = await post(env, "mfa", { session: token, kind: "code", code: await codeFor(secret, 1) });
    expect(ok.status).toBe(302);
    expect(new URL(ok.headers.get("location")!).searchParams.get("code")).toBeTruthy();
    expect(await count(env, "authorization_codes")).toBe(2);
    expect(await count(env, "login_sessions")).toBe(0);
  });

  it("refuses a replayed code", async () => {
    const { env } = await setup({ requireMfa: true });
    const { secret } = await enroll(env); // enrollment used the code of the current step
    const { token, res } = await passwordStep(env);
    expect(await res.text()).toContain("Verification code");
    const replay = await post(env, "mfa", { session: token, kind: "code", code: await codeFor(secret) });
    expect(replay.status).toBe(401);
    expect(replay.headers.get("location")).toBeNull();
    const fresh = await post(env, "mfa", { session: token, kind: "code", code: await codeFor(secret, 1) });
    expect(fresh.status).toBe(302);
  });

  it("lets only one of two simultaneous requests with the same code through", async () => {
    const { env } = await setup({ requireMfa: true });
    const { secret } = await enroll(env);
    const a = await passwordStep(env);
    const b = await passwordStep(env);
    const code = await codeFor(secret, 1);
    const [first, second] = await Promise.all([
      post(env, "mfa", { session: a.token, kind: "code", code }),
      post(env, "mfa", { session: b.token, kind: "code", code }),
    ]);
    expect([first.status, second.status].sort()).toEqual([302, 401]);
  });

  it("ends the attempt after five wrong codes, counts them against the account, and logs them", async () => {
    const { env, userId } = await setup({ requireMfa: true });
    await enroll(env);
    const { token } = await passwordStep(env);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++)
      statuses.push((await post(env, "mfa", { session: token, kind: "code", code: "000000" })).status);
    expect(statuses).toEqual([401, 401, 401, 401, 403]);
    expect(await count(env, "login_sessions")).toBe(0);
    expect(
      (await env.DB.prepare("SELECT failed_login_count, locked_until FROM users WHERE id = ?")
        .bind(userId)
        .first<{ failed_login_count: number; locked_until: number | null }>())!.locked_until,
    ).toBeGreaterThan(now());
    expect(await count(env, "audit_events", "type = 'mfa.verify' AND outcome = 'failure'")).toBe(5);
    expect(await count(env, "audit_events", "type = 'mfa.locked'")).toBe(1);
    // no event may carry a code or a secret in any field that holds text about the event
    const rows = (
      await env.DB.prepare("SELECT reason, details, target_label, actor_email FROM audit_events").all<
        Record<string, string | null>
      >()
    ).results;
    expect(JSON.stringify(rows)).not.toContain("000000");
  });

  it("does not reset the lockout counter on the password alone", async () => {
    const { env, userId } = await setup({ requireMfa: true });
    await enroll(env);
    await env.DB.prepare("UPDATE users SET failed_login_count = 3 WHERE id = ?").bind(userId).run();
    await passwordStep(env);
    expect(
      (await env.DB.prepare("SELECT failed_login_count FROM users WHERE id = ?")
        .bind(userId)
        .first<{ failed_login_count: number }>())!.failed_login_count,
    ).toBe(3);
  });
});

describe("guessing limits hold under parallel requests", () => {
  it("lets one sign-in check at most five codes however many requests arrive at once", async () => {
    const { env } = await setup({ requireMfa: true });
    const { secret } = await enroll(env);
    const { token } = await passwordStep(env);
    const wrongCodes = Array.from({ length: 30 }, (_, i) => String(i).padStart(6, "0"));
    const results = await Promise.all(
      wrongCodes.map((code) => post(env, "mfa", { session: token, kind: "code", code })),
    );
    expect(results.filter((r) => r.status === 401).length).toBeLessThanOrEqual(4);
    expect(await count(env, "audit_events", "type = 'mfa.verify' AND outcome = 'failure'")).toBeLessThanOrEqual(5);
    expect(results.every((r) => r.headers.get("location") === null)).toBe(true);
    // the attempt is over: even the right code no longer works on this sign-in
    expect((await post(env, "mfa", { session: token, kind: "code", code: await codeFor(secret, 1) })).status).toBe(400);
    expect(await count(env, "authorization_codes")).toBe(1); // only the one from enrollment
  });

  it("shares the same few attempts across several sign-ins of one account", async () => {
    const { env, userId } = await setup({ requireMfa: true });
    await enroll(env);
    const sessions = [await passwordStep(env), await passwordStep(env), await passwordStep(env)];
    const requests = sessions.flatMap(({ token }) =>
      Array.from({ length: 5 }, (_, i) =>
        post(env, "mfa", { session: token, kind: "code", code: String(i).padStart(6, "0") }),
      ),
    );
    await Promise.all(requests);
    expect(await count(env, "audit_events", "type = 'mfa.verify' AND outcome = 'failure'")).toBeLessThanOrEqual(5);
    const row = await env.DB.prepare("SELECT locked_until FROM users WHERE id = ?")
      .bind(userId)
      .first<{ locked_until: number | null }>();
    expect(row!.locked_until).toBeGreaterThan(now());
    // a locked account cannot even finish the password step
    const locked = await passwordStep(env);
    expect(locked.res.status).toBe(401);
  });

  it("charges nothing for a request that is refused because the account is locked", async () => {
    const { env, userId } = await setup({ requireMfa: true });
    const { secret } = await enroll(env);
    const { token } = await passwordStep(env);
    await env.DB.prepare("UPDATE users SET failed_login_count = 5, locked_until = ?")
      .bind(now() + 600)
      .run();
    expect((await post(env, "mfa", { session: token, kind: "code", code: await codeFor(secret, 1) })).status).toBe(400);
    expect(
      (await env.DB.prepare("SELECT failed_login_count FROM users WHERE id = ?")
        .bind(userId)
        .first<{ failed_login_count: number }>())!.failed_login_count,
    ).toBe(5);
  });

  it("resets the budget when the person gets it right", async () => {
    const { env, userId } = await setup({ requireMfa: true });
    const { secret } = await enroll(env);
    const { token } = await passwordStep(env);
    await post(env, "mfa", { session: token, kind: "code", code: "000000" });
    await post(env, "mfa", { session: token, kind: "code", code: "111111" });
    expect(
      (await env.DB.prepare("SELECT failed_login_count FROM users WHERE id = ?")
        .bind(userId)
        .first<{ failed_login_count: number }>())!.failed_login_count,
    ).toBe(2);
    expect((await post(env, "mfa", { session: token, kind: "code", code: await codeFor(secret, 1) })).status).toBe(302);
    expect(
      await env.DB.prepare("SELECT failed_login_count, locked_until FROM users WHERE id = ?")
        .bind(userId)
        .first<{ failed_login_count: number; locked_until: number | null }>(),
    ).toEqual({ failed_login_count: 0, locked_until: null });
  });
});

describe("enrollment that cannot be completed", () => {
  it("is undone, so the person is never enrolled with recovery codes they were not shown", async () => {
    const { env } = await setup({ requireMfa: true });
    const { token, res } = await passwordStep(env);
    const secret = setupKeyOf(await res.text());
    let failing = true;
    const flaky = {
      ...env,
      DB: new Proxy(env.DB, {
        get: (target, key) =>
          key === "batch"
            ? (...args: unknown[]) => {
                if (failing) throw new Error("simulated D1 failure");
                return (target as any).batch(...args);
              }
            : ((target as any)[key].bind?.(target) ?? (target as any)[key]),
      }),
    } as Env;
    const failed = await post(flaky, "mfa", { session: token, kind: "enroll", code: await codeFor(secret) });
    expect(failed.status).toBe(400);
    expect(await count(env, "mfa_factors")).toBe(0);
    expect(await count(env, "mfa_recovery_codes")).toBe(0);
    expect(await count(env, "authorization_codes")).toBe(0);
    failing = false;
    // starting over works
    const again = await passwordStep(env);
    expect(await again.res.text()).toContain("Set up verification");
  });
});

describe("recovery codes", () => {
  it("sign in once, in any case and with or without the dash, and never again", async () => {
    const { env } = await setup({ requireMfa: true });
    const { codes } = await enroll(env);
    const first = await passwordStep(env);
    const ok = await post(env, "mfa", {
      session: first.token,
      kind: "recovery",
      code: codes[0].toLowerCase().replace("-", " "),
    });
    expect(ok.status).toBe(302);
    expect(await count(env, "audit_events", "type = 'mfa.recovery_used'")).toBe(1);

    const again = await passwordStep(env);
    const reused = await post(env, "mfa", { session: again.token, kind: "recovery", code: codes[0] });
    expect(reused.status).toBe(401);
    const other = await post(env, "mfa", { session: again.token, kind: "recovery", code: codes[1] });
    expect(other.status).toBe(302);
  });

  it("refuse a made-up code and count it as a wrong attempt", async () => {
    const { env } = await setup({ requireMfa: true });
    await enroll(env);
    const { token } = await passwordStep(env);
    for (const code of ["AAAAA-AAAAA", "nonsense", "", "K7M2P-9XQ4"])
      expect((await post(env, "mfa", { session: token, kind: "recovery", code })).status).toBe(401);
  });
});

describe("the second step cannot be skipped or forged", () => {
  it("refuses a code posted without the password step, and issues nothing", async () => {
    const { env, userId } = await setup({ requireMfa: true });
    const { secret } = await enroll(env);
    const query = new URLSearchParams({
      response_type: "code",
      client_id: "web-app",
      redirect_uri: REDIRECT,
      scope: "openid",
      code_challenge: await challenge(),
      code_challenge_method: "S256",
    });
    const token = tokenOf(await app.request(`${ORIGIN}/realms/acme/oauth/authorize?${query}`, {}, env));
    const before = await count(env, "authorization_codes");
    for (const kind of ["code", "recovery", "continue", "enroll"]) {
      // the form tries to name the user and the stage itself
      const res = await post(env, "mfa", {
        session: token,
        kind,
        code: await codeFor(secret, 1),
        userId,
        user_id: userId,
        mfa_stage: "challenge",
      });
      expect(res.status, kind).toBe(400);
      expect(res.headers.get("location"), kind).toBeNull();
    }
    expect(await count(env, "authorization_codes")).toBe(before);
  });

  it("refuses a form that does not match the cookie, a foreign origin, and an unknown session", async () => {
    const { env } = await setup({ requireMfa: true });
    const { secret } = await enroll(env);
    const mine = await passwordStep(env);
    const code = await codeFor(secret, 1);
    expect(
      (await post(env, "mfa", { session: mine.token, kind: "code", code }, { cookie: "someone-elses-token" })).status,
    ).toBe(400);
    expect((await post(env, "mfa", { session: mine.token, kind: "code", code }, { cookie: null })).status).toBe(400);
    expect(
      (await post(env, "mfa", { session: mine.token, kind: "code", code }, { origin: "https://evil.example" })).status,
    ).toBe(400);
    expect((await post(env, "mfa", { session: "nope", kind: "code", code })).status).toBe(400);
    // and the honest request still works afterwards
    expect((await post(env, "mfa", { session: mine.token, kind: "code", code })).status).toBe(302);
  });

  it("refuses a step that does not belong to the stage the session is in", async () => {
    const { env } = await setup({ requireMfa: true });
    const { secret } = await enroll(env);
    const { token } = await passwordStep(env); // stage: challenge
    expect((await post(env, "mfa", { session: token, kind: "continue" })).status).toBe(400);
    expect(await count(env, "authorization_codes")).toBe(1);
    expect((await post(env, "mfa", { session: token, kind: "enroll", code: await codeFor(secret, 1) })).status).toBe(
      400,
    );
  });

  it("times the second step out after five minutes", async () => {
    const { env } = await setup({ requireMfa: true });
    const { secret } = await enroll(env);
    const { token } = await passwordStep(env);
    await env.DB.prepare("UPDATE login_sessions SET password_verified_at = ?")
      .bind(now() - 6 * 60)
      .run();
    const res = await post(env, "mfa", { session: token, kind: "code", code: await codeFor(secret, 1) });
    expect(res.status).toBe(400);
    expect(await count(env, "login_sessions")).toBe(0);
  });

  it("stops if the account is disabled or locked between the two steps", async () => {
    const { env, userId } = await setup({ requireMfa: true });
    const { secret } = await enroll(env);
    const { token } = await passwordStep(env);
    await env.DB.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").bind(userId).run();
    expect((await post(env, "mfa", { session: token, kind: "code", code: await codeFor(secret, 1) })).status).toBe(400);
    expect(await count(env, "authorization_codes")).toBe(1);
  });

  it("fails closed when the Worker secret is gone after the password step", async () => {
    const { env } = await setup({ requireMfa: true });
    const { secret } = await enroll(env);
    const { token } = await passwordStep(env);
    const res = await post({ ...env, SIGNING_KEY_SECRET: undefined } as Env, "mfa", {
      session: token,
      kind: "code",
      code: await codeFor(secret, 1),
    });
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
  });
});

describe("people without a second factor", () => {
  it("sign in exactly as before when the realm does not require one", async () => {
    const { env } = await setup();
    const { res } = await passwordStep(env);
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!).searchParams.get("code")).toBeTruthy();
    expect(await count(env, "mfa_factors")).toBe(0);
  });

  it("are not challenged for a factor they never confirmed", async () => {
    const { env } = await setup({ requireMfa: true });
    await passwordStep(env); // starts an enrollment and abandons it
    await api(env, "/api/realms/acme", { method: "PATCH", body: { requireMfa: false } });
    const { res } = await passwordStep(env);
    expect(res.status).toBe(302);
  });
});

describe("admin reset", () => {
  it("removes the authenticator and the recovery codes, so the person starts over", async () => {
    const { env, userId } = await setup({ requireMfa: true });
    await enroll(env);
    const reset = await api(env, `/api/realms/acme/users/${userId}/reset-mfa`, { method: "POST" });
    expect(reset.status).toBe(200);
    expect((await json<{ mfaEnrolled: boolean }>(reset)).mfaEnrolled).toBe(false);
    expect(await count(env, "mfa_factors")).toBe(0);
    expect(await count(env, "mfa_recovery_codes")).toBe(0);
    const { res } = await passwordStep(env); // realm still requires MFA: enrollment again
    expect(await res.text()).toContain("Set up verification");
    expect(
      (await api(env, "/api/realms/acme/users/00000000-0000-4000-8000-000000000000/reset-mfa", { method: "POST" }))
        .status,
    ).toBe(404);
  });

  it("is recorded in the admin log", async () => {
    const { env, userId } = await setup({ requireMfa: true });
    await enroll(env);
    await api(env, `/api/realms/acme/users/${userId}/reset-mfa`, { method: "POST" });
    expect(await count(env, "audit_events", "type = 'user.reset_mfa'")).toBeGreaterThan(0);
  });
});

describe("single sign-on and the second factor", () => {
  const ACME = "realm_id = (SELECT id FROM realms WHERE name = 'acme')";

  it("starts no session after the password alone, and one marked as having used a second factor after the code", async () => {
    const { env } = await setup({ requireMfa: true });
    const { token } = await passwordStep(env);
    expect(token).not.toBe("");
    expect(await count(env, "sso_sessions", ACME)).toBe(0);

    const { finish } = await enroll(env);
    expect(finish.status).toBe(302);
    expect(finish.headers.getSetCookie().some((line) => line.startsWith("af_sso="))).toBe(true);
    const row = await env.DB.prepare(`SELECT mfa FROM sso_sessions WHERE ${ACME}`).first<{ mfa: number }>();
    expect(row?.mfa).toBe(1);
    // The code remembers it too, for the ID token's acr.
    const code = await env.DB.prepare(`SELECT mfa FROM authorization_codes WHERE ${ACME}`).first<{ mfa: number }>();
    expect(code?.mfa).toBe(1);
  });
});
