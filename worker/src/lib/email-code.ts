// The six-digit code emailed for "Sign in with an email code". Short, so it is only as strong as the limits around it:
// 5 wrong guesses kill it, it lives 10 minutes, a resend replaces it, and it works once. Only a keyed hash is stored.
import { keyedHash } from "./seal";

export const EMAIL_CODE_TTL_SECONDS = 10 * 60;
export const EMAIL_CODE_MAX_FAILURES = 5;
export const EMAIL_CODE_RESEND_SECONDS = 60;
export const EMAIL_CODE_MAX_SENDS = 4; // the first send and three resends per sign-in attempt
const PURPOSE = "authflared-email-code-v1";

/** Six digits, every one equally likely (rejection sampling: 4_294_000_000 = 4294 * 10^6, so no modulo bias). */
export function generateEmailCode(): string {
  for (;;) {
    const [n] = crypto.getRandomValues(new Uint32Array(1));
    if (n! < 4_294_000_000) return String(n! % 1_000_000).padStart(6, "0");
  }
}

/** What a person typed, if it can be a code: digits only (spaces are dropped), exactly six. */
export function normalizeEmailCode(input: string): string | null {
  const clean = input.replace(/\s+/g, "");
  return /^\d{6}$/.test(clean) ? clean : null;
}

/** Bound to the realm and to this one sign-in attempt, so a code is useless anywhere else. */
export const hashEmailCode = (secret: string, realmId: string, sessionToken: string, code: string) =>
  keyedHash(secret, PURPOSE, `${realmId}:${sessionToken}:${code}`);
