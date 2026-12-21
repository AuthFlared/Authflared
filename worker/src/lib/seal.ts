// Encrypting small secrets at rest (the TOTP secret) and keyed hashing (recovery codes), under keys derived from the Worker
// secret SIGNING_KEY_SECRET with HKDF. Each purpose string yields an unrelated key, so a key for one use is useless for another.
//
// This is deliberately separate from the signing-key wrapping in lib/jwt.ts: that one derives its key with a plain SHA-256 and
// changing it would make every stored signing key unreadable. New code uses HKDF with a purpose; the old derivation stays as it is.
import { base64UrlToBytes, bytesToBase64Url } from "./secret";
import { hasUsableKeySecret } from "./jwt";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const SALT = encoder.encode("authflared/seal/v1");

async function material(secret: string): Promise<CryptoKey> {
  if (!hasUsableKeySecret(secret)) throw new Error("SIGNING_KEY_SECRET is missing or too short.");
  return crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
}

const aesKey = async (secret: string, purpose: string) =>
  crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: SALT, info: encoder.encode(purpose) },
    await material(secret),
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );

/** AES-256-GCM. `aad` binds the ciphertext to its owner (realm and user), so a row copied to another user will not decrypt. */
export async function seal(
  secret: string,
  purpose: string,
  plaintext: Uint8Array<ArrayBuffer>,
  aad: string,
): Promise<{ ciphertext: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(aad) },
    await aesKey(secret, purpose),
    plaintext,
  );
  return { ciphertext: bytesToBase64Url(new Uint8Array(sealed)), iv: bytesToBase64Url(iv) };
}

export async function open(
  secret: string,
  purpose: string,
  stored: { ciphertext: string; iv: string },
  aad: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const opened = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64UrlToBytes(stored.iv), additionalData: encoder.encode(aad) },
    await aesKey(secret, purpose),
    base64UrlToBytes(stored.ciphertext),
  );
  return new Uint8Array(opened);
}

/** HMAC-SHA256 hex of `value` under a purpose-specific key: a leaked table of hashes cannot be brute-forced without the Worker secret. */
export async function keyedHash(secret: string, purpose: string, value: string): Promise<string> {
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: SALT, info: encoder.encode(purpose) },
    await material(secret),
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
  return [...mac].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const text = (bytes: Uint8Array) => decoder.decode(bytes);
