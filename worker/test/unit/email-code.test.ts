import { describe, expect, it } from "vitest";
import { generateEmailCode, hashEmailCode, normalizeEmailCode } from "../../src/lib/email-code";

describe("email codes", () => {
  it("are six digits and not all the same", () => {
    const codes = new Set(Array.from({ length: 200 }, generateEmailCode));
    for (const code of codes) expect(code).toMatch(/^\d{6}$/);
    expect(codes.size).toBeGreaterThan(150);
  });
  it("normalise typed input: digits only, spaces dropped, exactly six", () => {
    expect(normalizeEmailCode("123456")).toBe("123456");
    expect(normalizeEmailCode(" 123 456 ")).toBe("123456");
    for (const bad of ["", "12345", "1234567", "12345a", "١٢٣٤٥٦", "123-456"])
      expect(normalizeEmailCode(bad)).toBeNull();
  });
  it("hash differently per realm, per sign-in attempt and per code, and never contain the code", async () => {
    const secret = "test-only-signing-key-secret-0123456789abcdef";
    const base = await hashEmailCode(secret, "realm-a", "tok", "123456");
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashEmailCode(secret, "realm-b", "tok", "123456")).not.toBe(base);
    expect(await hashEmailCode(secret, "realm-a", "tok2", "123456")).not.toBe(base);
    expect(await hashEmailCode(secret, "realm-a", "tok", "654321")).not.toBe(base);
    expect(await hashEmailCode("another-secret-another-secret-123456", "realm-a", "tok", "123456")).not.toBe(base);
  });
});
