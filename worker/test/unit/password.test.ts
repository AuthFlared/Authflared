import { describe, expect, it } from "vitest";
import { hashPassword, spendPasswordTime, verifyPassword } from "../../src/lib/password";

describe("passwords", () => {
  it("hashes to a self-describing, salted value that never contains the password", async () => {
    const hash = await hashPassword("correct horse battery");
    expect(hash).toMatch(/^pbkdf2-sha256\$100000\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(hash).not.toContain("correct");
    expect(await hashPassword("correct horse battery")).not.toBe(hash);
  });

  it("accepts the right password and rejects any other", async () => {
    const hash = await hashPassword("correct horse battery");
    expect(await verifyPassword("correct horse battery", hash)).toBe(true);
    expect(await verifyPassword("correct horse batter", hash)).toBe(false);
    expect(await verifyPassword("", hash)).toBe(false);
    expect(await verifyPassword("CORRECT HORSE BATTERY", hash)).toBe(false);
  });

  it("handles long and non-ASCII passwords", async () => {
    const password = "pässwörd-日本語-🔐".repeat(10);
    expect(await verifyPassword(password, await hashPassword(password))).toBe(true);
  });

  it.each([
    "",
    "plaintext",
    "pbkdf2-sha256$100000$AAAA",
    "md5$1$a$b",
    "pbkdf2-sha256$abc$AAAA$AAAA",
    "pbkdf2-sha256$0$AAAA$AAAA",
    "pbkdf2-sha256$100000$!!!$!!!",
  ])("never accepts a malformed stored value: %j", async (stored) => {
    expect(await verifyPassword("anything", stored)).toBe(false);
  });

  it("spends time on a missing user without throwing", async () => {
    await expect(spendPasswordTime("whatever")).resolves.toBeUndefined();
  });
});
