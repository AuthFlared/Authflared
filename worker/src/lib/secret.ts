export const bytesToBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** `bytes` bytes of randomness as a URL-safe string (43 characters for 32 bytes). */
export const randomToken = (bytes = 32) => bytesToBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));

/** A new client secret: 256 bits of randomness with a recognisable prefix. Shown to the administrator once. */
export const generateSecret = () => `afs_${randomToken(32)}`;

/**
 * SHA-256 hex digest. Client secrets, login-session tokens, and authorization codes are long random values, so a
 * fast hash is appropriate (unlike passwords, which need a slow, salted one). The database stores only the digest.
 */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Decodes URL-safe base64 (padding optional) to bytes. */
export const base64UrlToBytes = (value: string): Uint8Array<ArrayBuffer> => {
  const padded = value
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
};

/**
 * Compares two strings without stopping at the first difference. Only the length can leak, and the values compared are
 * fixed-length digests. (crypto.subtle.timingSafeEqual is not available everywhere this code runs, so it is not used.)
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let difference = left.length ^ right.length;
  for (let index = 0; index < Math.max(left.length, right.length); index++)
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  return difference === 0;
}
