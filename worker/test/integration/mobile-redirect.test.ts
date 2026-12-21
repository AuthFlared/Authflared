import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { randomToken } from "../../src/lib/secret";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const APP = "com.example.nursery:/oauth-callback";
const PASSWORD = "a-long-enough-password";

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
const pkce = async () => {
  const verifier = randomToken(32);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return {
    verifier,
    challenge: btoa(String.fromCharCode(...digest))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, ""),
  };
};

async function setup() {
  const env = testEnv();
  await api(env, "/api/realms", { method: "POST", body: { name: "acme", displayName: "Acme" } });
  const res = await api(env, "/api/realms/acme/clients", {
    method: "POST",
    body: { clientId: "nursery-app", name: "Nursery", type: "public", redirectUris: [APP] },
  });
  const user = await json<{ id: string }>(
    await api(env, "/api/realms/acme/users", { method: "POST", body: { email: "mia@acme.co", status: "active" } }),
  );
  await api(env, `/api/realms/acme/users/${user.id}/password`, { method: "POST", body: { password: PASSWORD } });
  return { env, created: res };
}

describe("mobile app redirects", () => {
  it("registers a public client with an app link, and refuses it for a confidential one", async () => {
    const { env, created } = await setup();
    expect(created.status).toBe(201);
    expect((await json<{ client: { redirectUris: string[] } }>(created)).client.redirectUris).toEqual([APP]);
    const confidential = await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "web-with-scheme", name: "x", type: "confidential", redirectUris: [APP] },
    });
    expect(confidential.status).toBe(422);
    const foreign = await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "foreign-app", name: "x", type: "public", redirectUris: ["myapp:/cb"] },
    });
    expect(foreign.status).toBe(422); // a one-word scheme can be claimed by any app
  });

  it("signs a mobile user in end to end: authorize, password, app link with a code, token exchange with PKCE", async () => {
    const { env } = await setup();
    const { verifier, challenge } = await pkce();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: "nursery-app",
      redirect_uri: APP,
      scope: "openid profile",
      state: "s1",
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    const page = await app.request(`${ORIGIN}/realms/acme/oauth/authorize?${query}`, {}, env);
    expect(page.status).toBe(200);
    // the sign-in form may send the browser on to the app link: form-action must allow exactly that scheme
    expect(page.headers.get("content-security-policy")).toContain("form-action 'self' com.example.nursery:");
    const token = /af_login=([^;]+)/.exec(page.headers.get("set-cookie") ?? "")![1];

    const login = await app.request(
      `${ORIGIN}/realms/acme/oauth/login`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: `af_login=${token}` },
        body: new URLSearchParams({ session: token, email: "mia@acme.co", password: PASSWORD }),
      },
      env,
    );
    expect(login.status).toBe(302);
    const location = new URL(login.headers.get("location")!);
    expect(`${location.protocol}${location.pathname}`).toBe("com.example.nursery:/oauth-callback");
    expect(location.searchParams.get("state")).toBe("s1");
    expect(location.searchParams.get("iss")).toContain("/realms/acme");
    const code = location.searchParams.get("code")!;
    expect(code).toBeTruthy();

    const exchange = (redirect: string, codeVerifier: string) =>
      app.request(
        `${ORIGIN}/realms/acme/oauth/token`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: "nursery-app",
            code,
            redirect_uri: redirect,
            code_verifier: codeVerifier,
          }),
        },
        env,
      );
    // a different redirect URI or the wrong verifier does not redeem the code...
    expect((await exchange("com.example.nursery:/other", verifier)).status).toBe(400);
    expect((await exchange(APP, randomToken(32))).status).toBe(400);
  });

  it("completes the exchange for the app that started the sign-in", async () => {
    const { env } = await setup();
    const { verifier, challenge } = await pkce();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: "nursery-app",
      redirect_uri: APP,
      scope: "openid profile",
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    const page = await app.request(`${ORIGIN}/realms/acme/oauth/authorize?${query}`, {}, env);
    const token = /af_login=([^;]+)/.exec(page.headers.get("set-cookie") ?? "")![1];
    const login = await app.request(
      `${ORIGIN}/realms/acme/oauth/login`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: `af_login=${token}` },
        body: new URLSearchParams({ session: token, email: "mia@acme.co", password: PASSWORD }),
      },
      env,
    );
    const code = new URL(login.headers.get("location")!).searchParams.get("code")!;
    const res = await app.request(
      `${ORIGIN}/realms/acme/oauth/token`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: "nursery-app",
          code,
          redirect_uri: APP,
          code_verifier: verifier,
        }),
      },
      env,
    );
    expect(res.status).toBe(200);
    const body = await json<{ access_token: string; refresh_token?: string; id_token?: string }>(res);
    expect(body.access_token).toBeTruthy();
    expect(body.refresh_token).toBeTruthy(); // a mobile app needs this to stay signed in
    expect(body.id_token).toBeTruthy();
  });

  it("refuses an authorize request whose redirect_uri is not registered", async () => {
    const { env } = await setup();
    const { challenge } = await pkce();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: "nursery-app",
      redirect_uri: "com.example.nursery:/stolen",
      scope: "openid",
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    const res = await app.request(`${ORIGIN}/realms/acme/oauth/authorize?${query}`, {}, env);
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
  });
});
