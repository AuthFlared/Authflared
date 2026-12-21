// Password hashing with PBKDF2-HMAC-SHA256 from WebCrypto. 100,000 is the most iterations the Workers runtime allows,
// which is below current OWASP guidance, so keep the lockout in the sign-in flow and revisit this if Workers lifts the cap.
const ITERATIONS = 100_000;
const PREFIX = "pbkdf2-sha256";

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

/** Compares without stopping at the first difference, so timing does not reveal how much matched. */
function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a[i] ^ b[i];
  return difference === 0;
}

/** `pbkdf2-sha256$<iterations>$<salt>$<hash>`, with a fresh random salt each time. */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `${PREFIX}$${ITERATIONS}$${toBase64(salt)}$${toBase64(await derive(password, salt, ITERATIONS))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [prefix, iterations, salt, hash] = stored.split("$");
  if (prefix !== PREFIX || !iterations || !salt || !hash) return false;
  const count = Number(iterations);
  if (!Number.isInteger(count) || count < 1 || count > 1_000_000) return false;
  try {
    return equal(await derive(password, fromBase64(salt), count), fromBase64(hash));
  } catch {
    return false; // malformed base64
  }
}

// A real hash that matches nothing. Checking a password against it takes as long as a real check, so signing in as
// an email that does not exist cannot be told apart from a wrong password by timing.
const DUMMY = `${PREFIX}$${ITERATIONS}$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=`;
export const spendPasswordTime = async (password: string) => {
  await verifyPassword(password, DUMMY);
};
