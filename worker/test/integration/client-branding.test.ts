import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { randomToken } from "../../src/lib/secret";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

const ORIGIN = "http://idp.test";
const REDIRECT = "https://app.acme.co/callback";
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
const challenge = async () => {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(randomToken(32))));
  return btoa(String.fromCharCode(...digest))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};
const base = { clientId: "web-app", name: "Web app", redirectUris: [REDIRECT] };

async function setup(realm: object = {}) {
  const env = testEnv();
  await api(env, "/api/realms", { method: "POST", body: { name: "acme", displayName: "Acme Corp", ...realm } });
  return env;
}
const createClient = (env: Env, body: object) =>
  api(env, "/api/realms/acme/clients", { method: "POST", body: { ...base, ...body } });
const signInPage = async (env: Env) => {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: "web-app",
    redirect_uri: REDIRECT,
    scope: "openid",
    state: "s",
    code_challenge: await challenge(),
    code_challenge_method: "S256",
  });
  return app.request(`${ORIGIN}/realms/acme/oauth/authorize?${query}`, {}, env);
};

describe("client branding API", () => {
  it("stores a design and returns it; a client with none returns null", async () => {
    const env = await setup();
    const none = await json<{ client: { branding: unknown } }>(await createClient(env, {}));
    expect(none.client.branding).toBeNull();
    const design = {
      layout: "split-left",
      mode: "dark",
      accentColor: "#336699",
      heroImageUrl: "https://cdn.example.com/hero.jpg",
      heroHeadline: "Welcome back",
      heroTagline: "Sign in to continue",
    };
    const env2 = await setup();
    const created = await json<{ client: { id: string; branding: unknown } }>(
      await createClient(env2, { branding: design }),
    );
    expect(created.client.branding).toEqual(design);
    expect(
      (await json<{ branding: unknown }>(await api(env2, `/api/realms/acme/clients/${created.client.id}`))).branding,
    ).toEqual(design);
  });

  it("rejects every value that is not safe to put on a page", async () => {
    const env = await setup();
    const bad: object[] = [
      { layout: "diagonal" },
      { mode: "sepia" },
      { accentColor: "red" },
      { accentColor: "#fff" },
      { accentColor: "#336699;} body{display:none" },
      { heroImageUrl: "javascript:alert(1)" },
      { heroImageUrl: "http://cdn.example.com/a.png" },
      { heroImageUrl: "data:image/png;base64,AAAA" },
      { heroImageUrl: `https://x.co/${"a".repeat(2100)}` },
      { logoUrl: "http://x.co/a.png" },
      { logoUrl: "javascript:alert(1)" },
      { heroHeadline: "x".repeat(81) },
      { heroHeadline: "" },
      { heroHeadline: "bad\u0000text" },
      { heroTagline: "x".repeat(201) },
      { unknownKey: "x" },
    ];
    for (const branding of bad) {
      const res = await createClient(env, { clientId: `c-${Math.random().toString(36).slice(2, 8)}`, branding });
      expect(res.status, JSON.stringify(branding)).toBe(422);
    }
  });

  it("replaces the whole design on update and clears it with null", async () => {
    const env = await setup();
    const { client } = await json<{ client: { id: string } }>(
      await createClient(env, { branding: { layout: "split-right", mode: "light" } }),
    );
    const url = `/api/realms/acme/clients/${client.id}`;
    expect(
      (
        await json<{ branding: unknown }>(
          await api(env, url, { method: "PATCH", body: { branding: { accentColor: "#aa0000" } } }),
        )
      ).branding,
    ).toEqual({ accentColor: "#aa0000" });
    expect(
      (await json<{ branding: unknown }>(await api(env, url, { method: "PATCH", body: { name: "Renamed" } }))).branding,
    ).toEqual({ accentColor: "#aa0000" });
    expect(
      (await json<{ branding: unknown }>(await api(env, url, { method: "PATCH", body: { branding: null } }))).branding,
    ).toBeNull();
  });

  it("drops a stored value that no longer passes the rules instead of rendering it", async () => {
    const env = await setup();
    const { client } = await json<{ client: { id: string } }>(await createClient(env, {}));
    for (const stored of ['{"layout":"nope"}', '{"heroImageUrl":"javascript:alert(1)"}', "[]", '"text"', "{}"]) {
      await env.DB.prepare("UPDATE clients SET branding = ? WHERE id = ?").bind(stored, client.id).run();
      expect(
        (await json<{ branding: unknown }>(await api(env, `/api/realms/acme/clients/${client.id}`))).branding,
        stored,
      ).toBeNull();
    }
  });
});

describe("the sign-in page uses the client's design", () => {
  it("renders the split layout, dark palette and hero for a client that asks for them, with the same security headers", async () => {
    const env = await setup({ accentColor: "#336699" });
    await createClient(env, {
      branding: {
        layout: "split-left",
        mode: "dark",
        heroImageUrl: "https://cdn.example.com/hero.jpg",
        heroHeadline: "Welcome back",
      },
    });
    const res = await signInPage(env);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('<body class="split split-left">');
    expect(body).toContain("color-scheme: dark;");
    expect(body).toContain('src="https://cdn.example.com/hero.jpg"');
    expect(body).toContain("--accent:#336699;"); // the realm's accent still applies where the client sets none
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("style-src 'nonce-");
    expect(csp).toContain("img-src 'self' data: https://cdn.example.com;"); // exactly the hero's host, not every https host
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toMatch(/img-src[^;]*\shttps:(\s|;)/);
    expect(csp).toMatch(/script-src 'sha256-[^' ]+'(;|$)/);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  it("renders a client with no design exactly like the realm's centered card", async () => {
    const env = await setup();
    await createClient(env, {});
    const body = await (await signInPage(env)).text();
    expect(body).toContain("<body>");
    expect(body).not.toContain("split");
    expect(body).not.toContain("color-scheme: dark;");
  });
});
