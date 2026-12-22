import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../../src/index";
import release from "../../../release.json";
import { isNewer, isVersion } from "../../src/domain/version";
import { adminHeaders } from "../support/admin";
import { testEnv } from "../support/helpers";

afterEach(() => void vi.unstubAllGlobals());

const answer = (body: unknown, status = 200) => {
  const fetcher = vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
};
async function check(env = testEnv()) {
  const res = await app.request("/api/version", { headers: await adminHeaders(env) }, env);
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}
const UNKNOWN = {
  version: release.version,
  latest: null,
  updateAvailable: false,
  securityUpdate: false,
  releaseUrl: null,
};

describe("GET /api/version", () => {
  it("does not tell the version to someone who is not an administrator", async () => {
    const fetcher = answer({ version: "99.0.0" });
    const res = await app.request("/api/version", {}, testEnv());
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain(release.version);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reports a newer release, and whether any release since this one fixed a security problem", async () => {
    answer({ version: "99.1.0", lastSecurityRelease: null });
    expect(await check()).toEqual({
      version: release.version,
      latest: "99.1.0",
      updateAvailable: true,
      securityUpdate: false,
      releaseUrl: "https://github.com/Authflared/Authflared/releases/tag/v99.1.0",
    });
    answer({ version: "99.1.0", lastSecurityRelease: "99.0.0" });
    expect(await check()).toMatchObject({ securityUpdate: true });
    answer({ version: "99.1.0", lastSecurityRelease: release.version });
    expect(await check()).toMatchObject({ updateAvailable: true, securityUpdate: false });
    answer({ version: release.version, lastSecurityRelease: release.version });
    expect(await check()).toMatchObject({ updateAvailable: false, securityUpdate: false });
  });

  it.each([
    ["an error", "nope", 404],
    ["something that is not JSON", "<html>", 200],
    ["a version that is not one", { version: "1.0.0/../../evil" }, 200],
    ["far too much", "x".repeat(10_000), 200],
  ])("still answers when GitHub sends %s", async (_, body, status) => {
    answer(body, status);
    expect(await check()).toEqual(UNKNOWN);
  });

  it("still answers when GitHub cannot be reached, and never asks when the check is off", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    expect(await check()).toEqual(UNKNOWN);
    const fetcher = answer({ version: "99.0.0" });
    expect(await check(testEnv({ UPDATE_CHECK: "off" }))).toEqual(UNKNOWN);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("versions", () => {
  it("compares numerically", () => {
    expect(isNewer("0.10.0", "0.9.9")).toBe(true);
    expect(isNewer("1.0.0", "0.99.99")).toBe(true);
    expect(isNewer("0.1.0", "0.1.0")).toBe(false);
    expect(isNewer("0.1.9", "0.2.0")).toBe(false);
  });

  it("release.json is valid", () => {
    expect(isVersion(release.version)).toBe(true);
    const security: string | null = release.lastSecurityRelease;
    if (security !== null) {
      expect(isVersion(security)).toBe(true);
      expect(isNewer(security, release.version)).toBe(false);
    }
  });
});
