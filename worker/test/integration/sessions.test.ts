import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { SsoSessionRepository } from "../../src/repositories/sso-sessions";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const api = async (env: Env, path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}) =>
  app.request(
    path,
    {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(init.auth === false ? {} : await adminHeaders(env)) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    },
    env,
  );
const json = async <T = Record<string, any>>(res: Response) => (await res.json()) as T;

async function setup() {
  const env = testEnv();
  const realms = new Map<string, string>();
  for (const name of ["acme", "other"]) {
    const realm = await json<{ id: string }>(
      await api(env, "/api/realms", { method: "POST", body: { name, displayName: name } }),
    );
    realms.set(name, realm.id);
  }
  const person = async (realm: string, email: string) =>
    (
      await json<{ id: string }>(
        await api(env, `/api/realms/${realm}/users`, {
          method: "POST",
          body: { email, displayName: email.split("@")[0], status: "active" },
        }),
      )
    ).id;
  const sessionsOf = (realm: string) => new SsoSessionRepository(env.DB, realms.get(realm)!);
  return { env, person, sessionsOf };
}

describe("sessions API", () => {
  it("lists live sessions with who they belong to, newest first, and pages them", async () => {
    const { env, person, sessionsOf } = await setup();
    const mia = await person("acme", "mia@example.com");
    const sam = await person("acme", "sam@example.com");
    const now = Math.floor(Date.now() / 1000);
    await sessionsOf("acme").create({ userId: mia, mfa: true }, 3600, now - 100);
    await sessionsOf("acme").create({ userId: sam, mfa: false }, 3600, now - 10);

    const all = await json<{ sessions: any[]; total: number }>(await api(env, "/api/realms/acme/sessions"));
    expect(all.total).toBe(2);
    expect(all.sessions.map((s) => s.email)).toEqual(["sam@example.com", "mia@example.com"]);
    expect(all.sessions[1]).toMatchObject({ userId: mia, displayName: "mia", mfa: true });
    expect(all.sessions[0].id).toMatch(/^[0-9a-f]{64}$/);

    const page = await json<{ sessions: any[]; total: number }>(
      await api(env, "/api/realms/acme/sessions?limit=1&offset=1"),
    );
    expect(page.total).toBe(2);
    expect(page.sessions.map((s) => s.email)).toEqual(["mia@example.com"]);
  });

  it("leaves out expired and idle sessions", async () => {
    const { env, person, sessionsOf } = await setup();
    const mia = await person("acme", "mia@example.com");
    const now = Math.floor(Date.now() / 1000);
    await sessionsOf("acme").create({ userId: mia, mfa: false }, 60, now - 120); // past its maximum lifetime
    await env.DB.prepare("UPDATE realms SET session_idle_timeout = 60 WHERE name = 'acme'").run();
    await sessionsOf("acme").create({ userId: mia, mfa: false }, 3600, now - 600); // idle for ten minutes
    const body = await json<{ sessions: unknown[]; total: number }>(await api(env, "/api/realms/acme/sessions"));
    expect(body).toMatchObject({ sessions: [], total: 0 });
  });

  it("ends a session, and the token stops working", async () => {
    const { env, person, sessionsOf } = await setup();
    const mia = await person("acme", "mia@example.com");
    const token = await sessionsOf("acme").create({ userId: mia, mfa: false }, 3600);
    const [session] = (await json<{ sessions: { id: string }[] }>(await api(env, "/api/realms/acme/sessions")))
      .sessions;

    expect((await api(env, `/api/realms/acme/sessions/${session!.id}`, { method: "DELETE" })).status).toBe(204);
    expect(await sessionsOf("acme").touch(token, 3600)).toBeNull();
    expect((await api(env, `/api/realms/acme/sessions/${session!.id}`, { method: "DELETE" })).status).toBe(404);
  });

  it("never shows or ends another realm's sessions", async () => {
    const { env, person, sessionsOf } = await setup();
    const ola = await person("other", "ola@example.com");
    await sessionsOf("other").create({ userId: ola, mfa: false }, 3600);
    const [theirs] = (await json<{ sessions: { id: string }[] }>(await api(env, "/api/realms/other/sessions")))
      .sessions;

    expect((await json<{ total: number }>(await api(env, "/api/realms/acme/sessions"))).total).toBe(0);
    expect((await api(env, `/api/realms/acme/sessions/${theirs!.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await json<{ total: number }>(await api(env, "/api/realms/other/sessions"))).total).toBe(1);
  });

  it("requires an administrator and rejects a malformed id", async () => {
    const { env } = await setup();
    expect((await api(env, "/api/realms/acme/sessions", { auth: false })).status).toBe(401);
    expect((await api(env, "/api/realms/acme/sessions/abc", { method: "DELETE", auth: false })).status).toBe(401);
    expect((await api(env, "/api/realms/acme/sessions/abc", { method: "DELETE" })).status).toBe(422);
  });
});
