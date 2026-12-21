import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const REDIRECT = "https://app.acme.co/callback";
const HERO = "https://images.example.com/office.jpg";
const OTHER_HERO = "https://cdn.example.org/team.jpg";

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

async function setup(branding?: Record<string, unknown> | null) {
  const env = testEnv();
  await api(env, "/api/realms", {
    method: "POST",
    body: { name: "acme", displayName: "Acme Corp", ...(branding ? { branding } : {}) },
  });
  const created = await json<{ id?: string; client?: { id: string } }>(
    await api(env, "/api/realms/acme/clients", {
      method: "POST",
      body: { clientId: "web-app", name: "Web app", redirectUris: [REDIRECT] },
    }),
  );
  return { env, clientRef: (created.client?.id ?? created.id)! };
}

const signInPage = async (env: Env) => {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: "web-app",
    redirect_uri: REDIRECT,
    scope: "openid",
    state: "s",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
  });
  const res = await app.request(`${ORIGIN}/realms/acme/oauth/authorize?${query}`, {}, env);
  return { html: await res.text(), csp: res.headers.get("content-security-policy") ?? "" };
};
const patchRealm = (env: Env, body: unknown) => api(env, "/api/realms/acme", { method: "PATCH", body });
const patchClient = (env: Env, id: string, branding: unknown) =>
  api(env, `/api/realms/acme/clients/${id}`, { method: "PATCH", body: { branding } });

describe("the realm's default design", () => {
  it("is the plain centered card until a design is set", async () => {
    const { env } = await setup();
    const { html } = await signInPage(env);
    expect(html).not.toContain("split-wrap");
    expect((await json(await api(env, "/api/realms/acme"))).branding).toBeNull();
  });

  it("puts every hosted page into the vertical split with the photo and words the realm chose", async () => {
    const { env } = await setup({
      layout: "split-left",
      mode: "dark",
      heroImageUrl: HERO,
      heroHeadline: "Welcome back",
      heroTagline: "Your cases, in one place",
    });
    const { html, csp } = await signInPage(env);
    expect(html).toContain("split-left");
    expect(html).toContain(`src="${HERO}"`);
    expect(html).toContain("Welcome back");
    expect(html).toContain("Your cases, in one place");
    expect(csp).toContain("img-src 'self' data: https://images.example.com");
    // Other hosted pages follow the realm, not only the sign-in page.
    const out = await app.request(`${ORIGIN}/realms/acme/oauth/logout`, {}, env);
    expect(await out.text()).toContain("split-wrap");
  });

  it("can be changed and cleared", async () => {
    const { env } = await setup();
    expect((await patchRealm(env, { branding: { layout: "split-right", heroHeadline: "Hi" } })).status).toBe(200);
    const split = (await signInPage(env)).html;
    expect(split).toContain("split-right");
    expect(split).toContain("Hi");
    expect((await patchRealm(env, { branding: null })).status).toBe(200);
    expect((await signInPage(env)).html).not.toContain("split-wrap");
  });

  it("refuses values that are not safe to put on a page", async () => {
    const { env } = await setup();
    for (const branding of [
      { heroImageUrl: "http://images.example.com/a.jpg" },
      { heroImageUrl: "javascript:alert(1)" },
      { heroImageUrl: "data:image/png;base64,AAAA" },
      { heroHeadline: "bad\u0000text" },
      { heroHeadline: "x".repeat(81) },
      { heroTagline: "x".repeat(201) },
      { layout: "sideways" },
      { mode: "sepia" },
      { accentColor: "red" }, // the accent is a realm column, not part of the design object
    ])
      expect((await patchRealm(env, { branding })).status, JSON.stringify(branding)).toBe(422);
    expect((await signInPage(env)).html).not.toContain("split-wrap");
  });
});

describe("a client's design over the realm's", () => {
  it("overrides only the fields it sets and inherits the rest", async () => {
    const { env, clientRef } = await setup({
      layout: "split-left",
      heroImageUrl: HERO,
      heroHeadline: "Realm headline",
      heroTagline: "Realm tagline",
    });
    expect((await patchClient(env, clientRef, { heroHeadline: "App headline", heroImageUrl: OTHER_HERO })).status).toBe(
      200,
    );
    const { html, csp } = await signInPage(env);
    expect(html).toContain("split-left"); // inherited
    expect(html).toContain("App headline"); // overridden
    expect(html).not.toContain("Realm headline");
    expect(html).toContain("Realm tagline"); // inherited
    expect(html).toContain(`src="${OTHER_HERO}"`);
    expect(csp).toContain("https://cdn.example.org");
    expect(csp).not.toContain("images.example.com");
  });

  it("can switch the layout back to a centered card", async () => {
    const { env, clientRef } = await setup({ layout: "split-left", heroHeadline: "Realm headline" });
    await patchClient(env, clientRef, { layout: "centered" });
    expect((await signInPage(env)).html).not.toContain("split-wrap");
  });

  it("falls back to the realm when the client's design is removed", async () => {
    const { env, clientRef } = await setup({ layout: "split-right", heroHeadline: "Realm headline" });
    await patchClient(env, clientRef, { layout: "centered" });
    await patchClient(env, clientRef, null);
    const { html } = await signInPage(env);
    expect(html).toContain("split-right");
    expect(html).toContain("Realm headline");
  });
});
