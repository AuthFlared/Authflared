// Time-based one-time passwords (RFC 6238 on top of RFC 4226 HOTP), as every authenticator app expects them:
// HMAC-SHA1, 30-second steps, 6 digits. SHA-1 is what the apps support; it is safe here because HMAC does not depend on collision resistance.
import { timingSafeEqual } from "./secret";

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Accept the code of the previous, current and next step, to forgive a phone clock that is a few seconds off. */
export const TOTP_WINDOW = 1;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 base32 without padding: the form authenticator apps take as a manual key. */
export function base32Encode(bytes: Uint8Array): string {
  let bits = 0,
    value = 0,
    out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** Returns null for anything that is not valid base32 (spaces, dashes and lowercase are tolerated). */
export function base32Decode(text: string): Uint8Array | null {
  const clean = text.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
  let bits = 0,
    value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) return null;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** A new random secret: 160 bits, the size RFC 4226 recommends. */
export const generateTotpSecret = () => crypto.getRandomValues(new Uint8Array(20));

/** The code for one counter value (RFC 4226 section 5.3). `digits` is 6 for authenticator apps; the RFC 6238 test vectors use 8. */
export async function hotp(secret: Uint8Array<ArrayBuffer>, counter: number, digits = TOTP_DIGITS): Promise<string> {
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const message = new ArrayBuffer(8);
  const view = new DataView(message);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export const stepAt = (seconds: number) => Math.floor(seconds / TOTP_STEP_SECONDS);

/**
 * The step `code` is valid for, or null. A step at or before `lastUsedStep` is refused, so a code that was already used (or
 * shoulder-surfed after use) cannot be used again. Every step in the window is checked even after a match, so the time taken
 * does not say which step matched.
 */
export async function matchTotp(
  secret: Uint8Array<ArrayBuffer>,
  code: string,
  nowSeconds: number,
  lastUsedStep = 0,
): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const current = stepAt(nowSeconds);
  let matched: number | null = null;
  for (let step = current - TOTP_WINDOW; step <= current + TOTP_WINDOW; step++) {
    const equal = timingSafeEqual(await hotp(secret, step), code);
    if (equal && step > lastUsedStep && matched === null) matched = step;
  }
  return matched;
}

/** The otpauth:// URI authenticator apps read from a QR code (the de facto Key URI format). */
export function otpauthUri({
  issuer,
  account,
  secret,
}: {
  issuer: string;
  account: string;
  secret: Uint8Array;
}): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${base32Encode(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`;
}
