import { base64UrlToBytes, bytesToBase64Url } from "./secret";

// JSON Web Tokens signed with RS256 (RSASSA-PKCS1-v1_5 with SHA-256), using only WebCrypto. A realm's keys are generated
// here, published as a JWK Set, and stored encrypted: see repositories/signing-keys.ts.

const RSA = {
  name: "RSASSA-PKCS1-v1_5",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
} as const;
const SIGN = { name: "RSASSA-PKCS1-v1_5" } as const;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type PublicJwk = { kty: "RSA"; kid: string; use: "sig"; alg: "RS256"; n: string; e: string };
export type PrivateJwk = JsonWebKey & { d: string };
export type NewSigningKey = { kid: string; publicJwk: PublicJwk; privateJwk: PrivateJwk };

const encodeJson = (value: unknown) => bytesToBase64Url(encoder.encode(JSON.stringify(value)));

/** The members of a JWK Set entry, picked one by one: exportKey also returns key_ops and ext, and a private key must never leak a member. */
const toPublicJwk = (jwk: JsonWebKey, kid: string): PublicJwk => ({
  kty: "RSA",
  kid,
  use: "sig",
  alg: "RS256",
  n: jwk.n!,
  e: jwk.e!,
});

/** RFC 7638 thumbprint: SHA-256 of the required members in lexicographic order. Identical keys get identical kids. */
async function thumbprint(jwk: JsonWebKey): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(JSON.stringify({ e: jwk.e, kty: "RSA", n: jwk.n })),
  );
  return bytesToBase64Url(new Uint8Array(digest));
}

/** A fresh 2048-bit RSA key pair. Slow (tens to hundreds of milliseconds), so it runs once per realm, on first use. */
export async function generateSigningKey(): Promise<NewSigningKey> {
  const pair = (await crypto.subtle.generateKey(RSA, true, ["sign", "verify"])) as CryptoKeyPair;
  const publicExport = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  const privateJwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as PrivateJwk;
  const kid = await thumbprint(publicExport);
  return { kid, publicJwk: toPublicJwk(publicExport, kid), privateJwk };
}

export const importSigningKey = (jwk: PrivateJwk) => crypto.subtle.importKey("jwk", jwk, RSA, false, ["sign"]);
export const importVerificationKey = (jwk: PublicJwk) => crypto.subtle.importKey("jwk", jwk, RSA, false, ["verify"]);

/** Builds `header.payload.signature`. The algorithm and key id are always set here; callers add only e.g. `typ`. */
export async function signJwt(
  key: CryptoKey,
  kid: string,
  payload: Record<string, unknown>,
  header: { typ?: string } = {},
): Promise<string> {
  const signingInput = `${encodeJson({ alg: "RS256", ...header, kid })}.${encodeJson(payload)}`;
  const signature = await crypto.subtle.sign(SIGN, key, encoder.encode(signingInput));
  return `${signingInput}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

export type VerifiedJwt = { header: Record<string, unknown>; payload: Record<string, unknown> };

/** Checks the signature against one public key (and that the token claims RS256), then returns the contents. Null if it does not verify. Expiry is the caller's to check. */
export async function verifyJwt(token: string, jwk: PublicJwk): Promise<VerifiedJwt | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(decoder.decode(base64UrlToBytes(parts[0])));
    if (header.alg !== "RS256" || header.kid !== jwk.kid) return null;
    const ok = await crypto.subtle.verify(
      SIGN,
      await importVerificationKey(jwk),
      base64UrlToBytes(parts[2]),
      encoder.encode(`${parts[0]}.${parts[1]}`),
    );
    return ok ? { header, payload: JSON.parse(decoder.decode(base64UrlToBytes(parts[1]))) } : null;
  } catch {
    return null;
  }
}

/** The contents of a token signed by any of these keys (a realm's own), or null. */
export async function verifyJwtWithKeys(token: string, keys: PublicJwk[]): Promise<VerifiedJwt | null> {
  for (const key of keys) {
    const verified = await verifyJwt(token, key);
    if (verified) return verified;
  }
  return null;
}

// --- Encrypting a private key at rest: AES-256-GCM under a key derived from a Worker secret. -----------------------------

const MIN_SECRET_LENGTH = 32;
export const hasUsableKeySecret = (secret: string | undefined): secret is string =>
  typeof secret === "string" && secret.length >= MIN_SECRET_LENGTH;

async function wrappingKey(secret: string): Promise<CryptoKey> {
  if (!hasUsableKeySecret(secret))
    throw new Error(`SIGNING_KEY_SECRET must be at least ${MIN_SECRET_LENGTH} characters.`);
  const raw = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** `aad` binds the ciphertext to its realm and key id, so a row copied to another realm (or kid) will not decrypt. */
export async function encryptPrivateJwk(
  secret: string,
  jwk: PrivateJwk,
  aad: string,
): Promise<{ ciphertext: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(aad) },
    await wrappingKey(secret),
    encoder.encode(JSON.stringify(jwk)),
  );
  return { ciphertext: bytesToBase64Url(new Uint8Array(sealed)), iv: bytesToBase64Url(iv) };
}

export async function decryptPrivateJwk(
  secret: string,
  stored: { ciphertext: string; iv: string },
  aad: string,
): Promise<PrivateJwk> {
  const opened = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64UrlToBytes(stored.iv), additionalData: encoder.encode(aad) },
    await wrappingKey(secret),
    base64UrlToBytes(stored.ciphertext),
  );
  return JSON.parse(decoder.decode(opened));
}
