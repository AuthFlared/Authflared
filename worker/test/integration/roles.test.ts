import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { randomToken } from "../../src/lib/secret";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const REDIRECT = "https://app.acme.co/callback";
const PASSWORD = "a-long-enough-password";
const FORM = "application/x-www-form-urlencoded";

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
const basic = (id: string, secret: string) => `Basic ${btoa(`${id}:${secret}`)}`;

/** A realm with an OAuth client, an HR role, and two people who can sign in: Hana (HR) and Ben. */
async function setup() {
  const env = testEnv();
  await api(env, "/api/realms", { method: "POST", body: { name: "acme", displayName: "Acme Corp" } });
  const web = await json<{ client: { id: string }; secret: string }>(
    await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: {
        clientId: "web-app",
        name: "Web app",
        redirectUris: [REDIRECT],
        grantTypes: ["authorization_code", "refresh_token"],
      },
    }),
  );
  const person = async (email: string, name: string) => {
    const user = await json<{ id: string }>(
      await api(env, "/api/realms/acme/users", {
        method: "POST",
        body: { email, displayName: name, status: "active" },
      }),
    );
    await api(env, `/api/realms/acme/users/${user.id}/password`, { method: "POST", body: { password: PASSWORD } });
    return user.id;
  };
  const hana = await person("hana@acme.co", "Hana");
  const ben = await person("ben@acme.co", "Ben");
  const hr = await json<{ id: string }>(
    await api(env, "/api/realms/acme/roles", {
      method: "POST",
      body: { name: "hr", description: "People operations" },
    }),
  );
  await api(env, `/api/realms/acme/users/${hana}/roles/${hr.id}`, { method: "PUT" });
  return { env, clientRef: web.client.id, secret: web.secret, hana, ben, hr: hr.id };
}

const restrict = (env: Env, kind: "clients", id: string, roleIds: string[]) =>
  api(env, `/api/realms/acme/${kind}/${id}/roles`, { method: "PUT", body: { roleIds } });

// --- OAuth -----------------------------------------------------------------------------------------------------------------

async function authorize(env: Env, cookies = "") {
  const verifier = randomToken(32);
  const query = new URLSearchParams({
    response_type: "code",
    client_id: "web-app",
    redirect_uri: REDIRECT,
    scope: "openid email offline_access",
    state: "xyz",
    code_challenge: await challengeOf(verifier),
    code_challenge_method: "S256",
  });
  const res = await app.request(
    `${ORIGIN}/realms/acme/oauth/authorize?${query}`,
    { headers: { cookie: cookies } },
    env,
  );
  return { res, verifier, query };
}
const cookieOf = (res: Response, name: string) => {
  const found = (res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie") ?? ""])
    .join("\n")
    .match(new RegExp(`${name}=([^;]+)`));
  return found ? `${name}=${found[1]}` : "";
};
async function signIn(env: Env, email: string, flow: { res: Response }) {
  const body = await flow.res.clone().text();
  const token = /name="session" value="([^"]+)"/.exec(body)?.[1] ?? "";
  return app.request(
    `${ORIGIN}/realms/acme/oauth/login`,
    {
      method: "POST",
      headers: { "content-type": FORM, cookie: cookieOf(flow.res, "af_login") },
      body: new URLSearchParams({ session: token, email, password: PASSWORD }),
    },
    env,
  );
}
const redeem = (env: Env, secret: string, code: string, verifier: string) =>
  app.request(
    `${ORIGIN}/realms/acme/oauth/token`,
    {
      method: "POST",
      headers: { "content-type": FORM, authorization: basic("web-app", secret) },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
      }),
    },
    env,
  );

describe("roles (admin API)", () => {
  it("creates, reads, updates, lists and deletes a role, and keeps names unique", async () => {
    const { env } = await setup();
    const made = await json<{ id: string; name: string }>(
      await api(env, "/api/realms/acme/roles", { method: "POST", body: { name: "finance" } }),
    );
    expect(made.name).toBe("finance");
    expect((await api(env, "/api/realms/acme/roles", { method: "POST", body: { name: "finance" } })).status).toBe(409);
    expect((await api(env, "/api/realms/acme/roles", { method: "POST", body: { name: "Not Valid" } })).status).toBe(
      422,
    );

    const patched = await json(
      await api(env, `/api/realms/acme/roles/${made.id}`, { method: "PATCH", body: { description: "Money" } }),
    );
    expect(patched.description).toBe("Money");
    // The name is immutable, so a rule written against it never changes meaning.
    expect(
      (await api(env, `/api/realms/acme/roles/${made.id}`, { method: "PATCH", body: { name: "other" } })).status,
    ).toBe(422);

    const list = await json<{ roles: unknown[]; total: number }>(await api(env, "/api/realms/acme/roles"));
    expect(list.total).toBe(2);
    expect((await api(env, `/api/realms/acme/roles/${made.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await api(env, `/api/realms/acme/roles/${made.id}`)).status).toBe(404);
  });

  it("assigns and removes a role, lists a person's roles and a role's members", async () => {
    const { env, ben, hana, hr } = await setup();
    expect((await api(env, `/api/realms/acme/users/${ben}/roles/${hr}`, { method: "PUT" })).status).toBe(204);
    expect((await api(env, `/api/realms/acme/users/${ben}/roles/${hr}`, { method: "PUT" })).status).toBe(204); // idempotent
    const mine = await json<{ roles: { name: string }[] }>(await api(env, `/api/realms/acme/users/${ben}/roles`));
    expect(mine.roles.map((role) => role.name)).toEqual(["hr"]);
    const members = await json<{ userIds: string[]; total: number }>(
      await api(env, `/api/realms/acme/roles/${hr}/members`),
    );
    expect(members.total).toBe(2);
    expect(members.userIds).toEqual(expect.arrayContaining([ben, hana]));
    expect((await api(env, `/api/realms/acme/users/${ben}/roles/${hr}`, { method: "DELETE" })).status).toBe(204);
    expect((await json<{ roles: unknown[] }>(await api(env, `/api/realms/acme/users/${ben}/roles`))).roles).toEqual([]);
    expect(
      (await api(env, `/api/realms/acme/users/${crypto.randomUUID()}/roles/${hr}`, { method: "PUT" })).status,
    ).toBe(404);
  });

  it("refuses to delete a role an application requires, and allows it after the rule is changed", async () => {
    const { env, clientRef, hr } = await setup();
    await restrict(env, "clients", clientRef, [hr]);
    const refused = await api(env, `/api/realms/acme/roles/${hr}`, { method: "DELETE" });
    expect(refused.status).toBe(409);
    expect((await json(refused)).error.code).toBe("role_in_use");
    await restrict(env, "clients", clientRef, []);
    expect((await api(env, `/api/realms/acme/roles/${hr}`, { method: "DELETE" })).status).toBe(204);
  });

  it("rejects a rule that names a role from another realm or one that does not exist", async () => {
    const { env, clientRef } = await setup();
    await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
    const foreign = await json<{ id: string }>(
      await api(env, "/api/realms/other/roles", { method: "POST", body: { name: "hr" } }),
    );
    expect((await restrict(env, "clients", clientRef, [foreign.id])).status).toBe(422);
    expect((await restrict(env, "clients", clientRef, [crypto.randomUUID()])).status).toBe(422);
    const rule = await json<{ roles: unknown[] }>(await api(env, `/api/realms/acme/clients/${clientRef}/roles`));
    expect(rule.roles).toEqual([]);
  });

  it("keeps roles per realm", async () => {
    const { env } = await setup();
    await api(env, "/api/realms", { method: "POST", body: { name: "other", displayName: "Other" } });
    expect((await json<{ total: number }>(await api(env, "/api/realms/other/roles"))).total).toBe(0);
  });

  it("requires an administrator", async () => {
    const { env, hr } = await setup();
    for (const path of ["/api/realms/acme/roles", `/api/realms/acme/roles/${hr}/members`])
      expect((await app.request(path, {}, env)).status).toBe(401);
  });

  it("writes role changes to the audit log", async () => {
    const { env, ben, hr } = await setup();
    await api(env, `/api/realms/acme/users/${ben}/roles/${hr}`, { method: "PUT" });
    const types = (
      await json<{ events: { type: string }[] }>(await api(env, "/api/realms/acme/events?limit=50"))
    ).events.map((event) => event.type);
    expect(types).toEqual(expect.arrayContaining(["role.create", "user.role_assign"]));
  });
});

describe("an OAuth client that requires a role", () => {
  it("signs in a person who holds the role", async () => {
    const { env, clientRef, hr } = await setup();
    await restrict(env, "clients", clientRef, [hr]);
    const flow = await authorize(env);
    const res = await signIn(env, "hana@acme.co", flow);
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!).searchParams.get("code")).toBeTruthy();
  });

  it("refuses a person who lacks it after the right password, with no code and no single sign-on session", async () => {
    const { env, clientRef, hr } = await setup();
    await restrict(env, "clients", clientRef, [hr]);
    const flow = await authorize(env);
    const res = await signIn(env, "ben@acme.co", flow);
    expect(res.status).toBe(403);
    expect(res.headers.get("location")).toBeNull();
    expect(cookieOf(res, "af_sso")).toBe("");
    expect(await res.text()).toContain("doesn&#39;t have access");
    const events = await json<{ events: { type: string; reason: string | null; outcome: string }[] }>(
      await api(env, "/api/realms/acme/events?limit=50"),
    );
    expect(events.events.some((event) => event.outcome === "failure" && event.reason === "no_access")).toBe(true);
  });

  it("is open to everyone when it requires nothing", async () => {
    const { env } = await setup();
    const res = await signIn(env, "ben@acme.co", await authorize(env));
    expect(res.status).toBe(302);
  });

  it("refuses a person who is already signed in elsewhere (single sign-on cannot skip the rule)", async () => {
    const { env, clientRef, hr } = await setup();
    // Ben signs in while the client is open to everyone, which starts a single sign-on session.
    const first = await signIn(env, "ben@acme.co", await authorize(env));
    const sso = cookieOf(first, "af_sso");
    expect(sso).not.toBe("");
    await restrict(env, "clients", clientRef, [hr]);
    const again = await authorize(env, sso);
    expect(again.res.status).toBe(403);
    expect(again.res.headers.get("location")).toBeNull();
    // With prompt=none the application is told, in OAuth's own terms.
    const quiet = await app.request(
      `${ORIGIN}/realms/acme/oauth/authorize?${again.query}&prompt=none`,
      { headers: { cookie: sso } },
      env,
    );
    expect(new URL(quiet.headers.get("location")!).searchParams.get("error")).toBe("access_denied");
  });

  it("stops issuing tokens when the role is taken away after the code was issued", async () => {
    const { env, clientRef, hr, hana, secret } = await setup();
    await restrict(env, "clients", clientRef, [hr]);
    const flow = await authorize(env);
    const code = new URL((await signIn(env, "hana@acme.co", flow)).headers.get("location")!).searchParams.get("code")!;
    await api(env, `/api/realms/acme/users/${hana}/roles/${hr}`, { method: "DELETE" });
    const res = await redeem(env, secret, code, flow.verifier);
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe("invalid_grant");
  });

  it("stops refreshing and userinfo when the role is taken away", async () => {
    const { env, clientRef, hr, hana, secret } = await setup();
    await restrict(env, "clients", clientRef, [hr]);
    const flow = await authorize(env);
    const code = new URL((await signIn(env, "hana@acme.co", flow)).headers.get("location")!).searchParams.get("code")!;
    const tokens = await json<{ access_token: string; refresh_token: string }>(
      await redeem(env, secret, code, flow.verifier),
    );
    const userinfo = () =>
      app.request(
        `${ORIGIN}/realms/acme/oauth/userinfo`,
        { headers: { authorization: `Bearer ${tokens.access_token}` } },
        env,
      );
    expect((await userinfo()).status).toBe(200);
    await api(env, `/api/realms/acme/users/${hana}/roles/${hr}`, { method: "DELETE" });
    expect((await userinfo()).status).toBe(401);
    const refreshed = await app.request(
      `${ORIGIN}/realms/acme/oauth/token`,
      {
        method: "POST",
        headers: { "content-type": FORM, authorization: basic("web-app", secret) },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }),
      },
      env,
    );
    expect(refreshed.status).toBe(400);
  });
});

const claimsOf = (jwt: string) => JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));

describe("the roles claim on access tokens", () => {
  const userToken = async (env: Env, secret: string, email: string) => {
    const flow = await authorize(env);
    const code = new URL((await signIn(env, email, flow)).headers.get("location")!).searchParams.get("code")!;
    return json<{ access_token: string; refresh_token: string }>(await redeem(env, secret, code, flow.verifier));
  };
  const refresh = (env: Env, secret: string, refreshToken: string) =>
    app.request(
      `${ORIGIN}/realms/acme/oauth/token`,
      {
        method: "POST",
        headers: { "content-type": FORM, authorization: basic("web-app", secret) },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
      },
      env,
    );

  it("carries the person's role names, an empty list for someone with none, and re-reads them on refresh", async () => {
    const { env, hr, hana, secret } = await setup();
    const hanaTokens = await userToken(env, secret, "hana@acme.co");
    expect(claimsOf(hanaTokens.access_token).roles).toEqual(["hr"]);
    expect(claimsOf((await userToken(env, secret, "ben@acme.co")).access_token).roles).toEqual([]);

    await api(env, `/api/realms/acme/users/${hana}/roles/${hr}`, { method: "DELETE" });
    const refreshed = await json<{ access_token: string }>(await refresh(env, secret, hanaTokens.refresh_token));
    expect(claimsOf(refreshed.access_token).roles).toEqual([]);
  });

  describe("for a service client", () => {
    const service = async () => {
      const ctx = await setup();
      const created = await json<{ client: { id: string }; secret: string }>(
        await api(ctx.env, "/api/realms/acme/clients", {
          method: "POST",
          body: { clientId: "report-generator", name: "Reports", grantTypes: ["client_credentials"] },
        }),
      );
      await ctx.env.DB.prepare("UPDATE clients SET service_scopes = ? WHERE id = ?")
        .bind(JSON.stringify(["users:invite"]), created.client.id)
        .run();
      const token = async () =>
        claimsOf(
          (
            await json<{ access_token: string }>(
              await app.request(
                `${ORIGIN}/realms/acme/oauth/token`,
                {
                  method: "POST",
                  headers: { "content-type": FORM, authorization: basic("report-generator", created.secret) },
                  body: new URLSearchParams({ grant_type: "client_credentials", scope: "users:invite" }),
                },
                ctx.env,
              ),
            )
          ).access_token,
        );
      return { ...ctx, id: created.client.id, token };
    };

    it("has no roles until some are set, then carries them", async () => {
      const { env, id, hr, token } = await service();
      expect((await token()).roles).toEqual([]);
      const put = await api(env, `/api/realms/acme/clients/${id}/service-roles`, {
        method: "PUT",
        body: { roleIds: [hr] },
      });
      expect(put.status).toBe(200);
      expect((await json<{ roles: { name: string }[] }>(put)).roles.map((r) => r.name)).toEqual(["hr"]);
      expect((await token()).roles).toEqual(["hr"]);
      await api(env, `/api/realms/acme/clients/${id}/service-roles`, { method: "PUT", body: { roleIds: [] } });
      expect((await token()).roles).toEqual([]);
    });

    it("rejects an unknown role and an unknown client, and is not the same list as the roles a person needs", async () => {
      const { env, id, hr } = await service();
      expect(
        (
          await api(env, `/api/realms/acme/clients/${id}/service-roles`, {
            method: "PUT",
            body: { roleIds: [crypto.randomUUID()] },
          })
        ).status,
      ).toBe(422);
      expect((await api(env, `/api/realms/acme/clients/${crypto.randomUUID()}/service-roles`)).status).toBe(404);
      await api(env, `/api/realms/acme/clients/${id}/service-roles`, { method: "PUT", body: { roleIds: [hr] } });
      expect(await json(await api(env, `/api/realms/acme/clients/${id}/roles`))).toEqual({ roles: [] });
    });

    it("loses a role when the role is deleted", async () => {
      const { env, id, hr, hana, token } = await service();
      await api(env, `/api/realms/acme/clients/${id}/service-roles`, { method: "PUT", body: { roleIds: [hr] } });
      await api(env, `/api/realms/acme/users/${hana}/roles/${hr}`, { method: "DELETE" });
      expect((await api(env, `/api/realms/acme/roles/${hr}`, { method: "DELETE" })).status).toBe(204);
      expect((await token()).roles).toEqual([]);
    });
  });
});
