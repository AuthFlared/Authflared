import { describe, expect, it } from "vitest";
import app from "../../src/index";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";
import { createTestBucket } from "../support/r2";

const ORIGIN = "http://idp.test";
const REDIRECT = "https://app.acme.co/callback";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

const send = async (env: Env, path: string, method: string, body: unknown) =>
  app.request(
    path,
    {
      method,
      headers: { "content-type": "application/json", ...(await adminHeaders(env)) },
      body: JSON.stringify(body),
    },
    env,
  );

async function setup() {
  const { bucket, objects } = createTestBucket();
  const env = testEnv({ BRANDING_IMAGES: bucket });
  await send(env, "/api/realms", "POST", { name: "acme", displayName: "Acme Corp" });
  await send(env, "/api/realms", "POST", { name: "other", displayName: "Other" });
  await send(env, "/api/realms/acme/clients", "POST", { clientId: "web-app", name: "Web", redirectUris: [REDIRECT] });
  return { env, objects };
}

const upload = async (env: Env, body: Uint8Array, type = "image/png") =>
  app.request(
    "/api/realms/acme/branding/images",
    { method: "POST", headers: { "content-type": type, ...(await adminHeaders(env)) }, body },
    env,
  );
const urlOf = async (res: Response) => ((await res.json()) as { url: string }).url;

describe("sign-in page photos", () => {
  it("stores a photo, serves it safely, and shows it on the sign-in page", async () => {
    const { env } = await setup();
    const res = await upload(env, PNG);
    expect(res.status).toBe(201);
    const url = await urlOf(res);
    expect(url).toMatch(/^\/realms\/acme\/branding\/[0-9a-f]{64}\.png$/);

    const file = await app.request(`${ORIGIN}${url}`, {}, env);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("image/png");
    expect(file.headers.get("x-content-type-options")).toBe("nosniff");
    expect(file.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PNG);

    const patched = await send(env, "/api/realms/acme", "PATCH", {
      branding: { layout: "split-right", heroImageUrl: url },
    });
    expect(patched.status).toBe(200);
    const query = new URLSearchParams({
      response_type: "code",
      client_id: "web-app",
      redirect_uri: REDIRECT,
      scope: "openid",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
    });
    const page = await app.request(`${ORIGIN}/realms/acme/oauth/authorize?${query}`, {}, env);
    expect(await page.text()).toContain(`src="${url}"`);
    expect(page.headers.get("content-security-policy")).toContain("img-src 'self' data:");
  });

  it("takes the type from the bytes, not from the header", async () => {
    const { env } = await setup();
    expect(await urlOf(await upload(env, JPEG, "image/png"))).toMatch(/\.jpg$/);
  });

  it("refuses SVG and other content, whatever it claims to be", async () => {
    const { env, objects } = await setup();
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect((await upload(env, svg, "image/svg+xml")).status).toBe(415);
    expect((await upload(env, svg, "image/png")).status).toBe(415);
    expect(objects.size).toBe(0);
  });

  it("refuses a photo over 5 MB", async () => {
    const { env, objects } = await setup();
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    big.set(PNG);
    expect((await upload(env, big)).status).toBe(413);
    expect(objects.size).toBe(0);
  });

  it("needs an administrator to upload", async () => {
    const { env, objects } = await setup();
    const res = await app.request(
      "/api/realms/acme/branding/images",
      { method: "POST", headers: { "content-type": "image/png" }, body: PNG },
      env,
    );
    expect(res.status).toBe(401);
    expect(objects.size).toBe(0);
  });

  it("does not serve one realm's photo under another, or any other key", async () => {
    const { env } = await setup();
    const url = await urlOf(await upload(env, PNG));
    expect((await app.request(url.replace("/acme/", "/other/"), {}, env)).status).toBe(404);
    expect((await app.request("/realms/acme/branding/nope.png", {}, env)).status).toBe(404);
  });

  it("accepts only an uploaded photo's path or https as the image", async () => {
    const { env } = await setup();
    for (const heroImageUrl of ["/admin/x.png", "//evil.example.com/x.png", "http://example.com/x.png"]) {
      const res = await send(env, "/api/realms/acme", "PATCH", { branding: { heroImageUrl } });
      expect(res.status, heroImageUrl).toBe(422);
    }
  });
});
