// Single-use recovery codes: what a person types when they have lost their authenticator. Ten codes of 50 random bits each,
// written as XXXXX-XXXXX from an alphabet without look-alike characters (no 0/O, 1/I/L). Only a keyed hash is stored.
import { keyedHash } from "./seal";

export const RECOVERY_CODE_COUNT = 10;
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // 31 characters; rejection sampling below keeps every one equally likely
const PURPOSE = "authflared-mfa-recovery-v1";

/** Ten new codes, e.g. "K7M2P-9XQ4T". */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  return Array.from({ length: count }, () => {
    let chars = "";
    while (chars.length < 10) {
      for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
        if (byte < 248 && chars.length < 10) chars += ALPHABET[byte % ALPHABET.length]; // 248 = 31 * 8: no modulo bias
      }
    }
    return `${chars.slice(0, 5)}-${chars.slice(5)}`;
  });
}

/** What is stored and compared: upper case, without dashes or spaces, so "k7m2p 9xq4t" matches "K7M2P-9XQ4T". Null if it cannot be a code. */
export function normalizeRecoveryCode(input: string): string | null {
  const clean = input.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z2-9]{10}$/.test(clean) && [...clean].every((char) => ALPHABET.includes(char)) ? clean : null;
}

export const hashRecoveryCode = (secret: string, normalized: string) => keyedHash(secret, PURPOSE, normalized);
