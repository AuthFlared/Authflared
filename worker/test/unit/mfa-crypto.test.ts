import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  hotp,
  matchTotp,
  otpauthUri,
  stepAt,
} from "../../src/lib/totp";
import { open, seal } from "../../src/lib/seal";
import { generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode } from "../../src/lib/recovery-codes";

const SECRET = "test-only-signing-key-secret-0123456789abcdef";
const ascii = (text: string) => new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;

describe("TOTP", () => {
  // RFC 6238 Appendix B, SHA-1, secret "12345678901234567890", 8-digit codes.
  it.each([
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ])("matches the RFC 6238 test vector at T=%i", async (time, expected) => {
    expect(await hotp(ascii("12345678901234567890"), stepAt(time), 8)).toBe(expected);
  });

  it("gives the 6-digit form authenticator apps show (RFC 6238 T=59 -> 287082)", async () => {
    expect(await hotp(ascii("12345678901234567890"), stepAt(59))).toBe("287082");
  });

  it("matches RFC 4226 Appendix D HOTP values", async () => {
    const expected = [
      "755224",
      "287082",
      "359152",
      "969429",
      "338314",
      "254676",
      "287922",
      "162583",
      "399871",
      "520489",
    ];
    for (let counter = 0; counter < expected.length; counter++)
      expect(await hotp(ascii("12345678901234567890"), counter)).toBe(expected[counter]);
  });

  it("accepts the previous, current and next step and nothing else", async () => {
    const secret = generateTotpSecret() as Uint8Array<ArrayBuffer>;
    const now = 1_800_000_015;
    const step = stepAt(now);
    for (const offset of [-1, 0, 1])
      expect(await matchTotp(secret, await hotp(secret, step + offset), now)).toBe(step + offset);
    for (const offset of [-2, 2, 10])
      expect(await matchTotp(secret, await hotp(secret, step + offset), now)).toBeNull();
  });

  it("refuses a step that was already used (replay), but accepts a later one", async () => {
    const secret = generateTotpSecret() as Uint8Array<ArrayBuffer>;
    const now = 1_800_000_015,
      step = stepAt(now);
    const code = await hotp(secret, step);
    expect(await matchTotp(secret, code, now, step)).toBeNull();
    expect(await matchTotp(secret, code, now, step - 1)).toBe(step);
    expect(await matchTotp(secret, await hotp(secret, step + 1), now, step)).toBe(step + 1);
  });

  it("rejects anything that is not exactly six digits", async () => {
    const secret = generateTotpSecret() as Uint8Array<ArrayBuffer>;
    for (const bad of ["", "12345", "1234567", "12345a", " 123456", "123 456", "１２３４５６"])
      expect(await matchTotp(secret, bad, 1_800_000_000), bad).toBeNull();
  });

  it("round-trips base32 and tolerates spaces, dashes and lower case from a user", () => {
    const bytes = generateTotpSecret();
    const text = base32Encode(bytes);
    expect(text).toMatch(/^[A-Z2-7]{32}$/);
    expect([...base32Decode(text)!]).toEqual([...bytes]);
    expect([...base32Decode(text.toLowerCase().replace(/(.{4})/g, "$1 "))!]).toEqual([...bytes]);
    expect(base32Decode("not base32!")).toBeNull();
    expect(base32Encode(ascii("12345678901234567890"))).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"); // RFC 4648 / RFC 6238 test key
  });

  it("builds the otpauth URI apps read, with the issuer and account escaped", () => {
    const uri = otpauthUri({ issuer: "Acme & Co", account: "mia@acme.co", secret: ascii("12345678901234567890") });
    expect(uri).toBe(
      "otpauth://totp/Acme%20%26%20Co:mia%40acme.co?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Acme%20%26%20Co&algorithm=SHA1&digits=6&period=30",
    );
  });
});

describe("sealing a secret at rest", () => {
  it("round-trips, and the ciphertext does not contain the plaintext", async () => {
    const plain = generateTotpSecret() as Uint8Array<ArrayBuffer>;
    const stored = await seal(SECRET, "authflared-mfa-totp-v1", plain, "realm-1:user-1");
    expect([...(await open(SECRET, "authflared-mfa-totp-v1", stored, "realm-1:user-1"))]).toEqual([...plain]);
    expect(stored.ciphertext).not.toContain(base32Encode(plain));
  });

  it("does not open under another user, another purpose, or another secret", async () => {
    const stored = await seal(
      SECRET,
      "authflared-mfa-totp-v1",
      generateTotpSecret() as Uint8Array<ArrayBuffer>,
      "realm-1:user-1",
    );
    await expect(open(SECRET, "authflared-mfa-totp-v1", stored, "realm-1:user-2")).rejects.toThrow();
    await expect(open(SECRET, "something-else", stored, "realm-1:user-1")).rejects.toThrow();
    await expect(open(`${SECRET}-other`, "authflared-mfa-totp-v1", stored, "realm-1:user-1")).rejects.toThrow();
  });

  it("refuses to work without a usable Worker secret", async () => {
    await expect(seal("short", "p", new Uint8Array(4), "a")).rejects.toThrow(/SIGNING_KEY_SECRET/);
    await expect(seal(undefined as unknown as string, "p", new Uint8Array(4), "a")).rejects.toThrow(
      /SIGNING_KEY_SECRET/,
    );
  });
});

describe("recovery codes", () => {
  it("makes ten distinct XXXXX-XXXXX codes without look-alike characters", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/);
      expect(normalizeRecoveryCode(code)).not.toBeNull();
    }
  });

  it("normalizes what people type, and refuses what cannot be a code", () => {
    expect(normalizeRecoveryCode("k7m2p-9xq4t")).toBe("K7M2P9XQ4T");
    expect(normalizeRecoveryCode(" k7m2p 9xq4t ")).toBe("K7M2P9XQ4T");
    for (const bad of ["", "K7M2P", "K7M2P-9XQ4", "K7M2P-9XQ4TT", "O7M2P-9XQ4T", "17M2P-9XQ4T", "K7M2P-9XQ4!"])
      expect(normalizeRecoveryCode(bad), bad).toBeNull();
  });

  it("stores only a keyed hash: stable for one secret, different under another", async () => {
    const a = await hashRecoveryCode(SECRET, "K7M2P9XQ4T");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashRecoveryCode(SECRET, "K7M2P9XQ4T")).toBe(a);
    expect(await hashRecoveryCode(`${SECRET}-other`, "K7M2P9XQ4T")).not.toBe(a);
    expect(await hashRecoveryCode(SECRET, "K7M2P9XQ4U")).not.toBe(a);
  });
});
