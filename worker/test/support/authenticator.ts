import { bytesToBase64Url } from "../../src/lib/secret";

// A passkey device in software: it makes real P-256 keys and real signatures, so tests check what a browser would send.

const utf8 = (text: string) => new TextEncoder().encode(text);
const concat = (...parts: Uint8Array[]) => new Uint8Array(parts.flatMap((part) => [...part]));
const sha256 = async (bytes: Uint8Array) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
const uint = (value: number, size: number) =>
  Uint8Array.from({ length: size }, (_, i) => Math.floor(value / 256 ** (size - 1 - i)) % 256);

/** Just enough CBOR for an attestation object and a COSE key. */
function cbor(value: number | string | Uint8Array | Map<number | string, unknown>): Uint8Array {
  const head = (major: number, n: number) =>
    n < 24
      ? Uint8Array.of((major << 5) | n)
      : n < 256
        ? Uint8Array.of((major << 5) | 24, n)
        : concat(Uint8Array.of((major << 5) | 25), uint(n, 2));
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") return concat(head(3, utf8(value).length), utf8(value));
  if (value instanceof Uint8Array) return concat(head(2, value.length), value);
  return concat(head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v as number)]));
}

/** WebCrypto signs as r || s; authenticators send ASN.1. */
function toDer(signature: Uint8Array) {
  const integer = (bytes: Uint8Array) => {
    const from = bytes.findIndex((byte) => byte !== 0);
    const trimmed = bytes.slice(from);
    const body = trimmed[0] & 0x80 ? concat(Uint8Array.of(0), trimmed) : trimmed;
    return concat(Uint8Array.of(2, body.length), body);
  };
  const body = concat(integer(signature.slice(0, 32)), integer(signature.slice(32)));
  return concat(Uint8Array.of(0x30, body.length), body);
}

export type Answer = { origin?: string; rpId?: string; verified?: boolean; counter?: number; userId?: string };

export async function createAuthenticator(origin: string, userId: string) {
  const keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const point = new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);
  const credentialId = crypto.getRandomValues(new Uint8Array(16));
  const id = bytesToBase64Url(credentialId);
  const clientData = (type: string, challenge: string, from: string) =>
    utf8(JSON.stringify({ type, challenge, origin: from, crossOrigin: false }));
  // Flags: 1 = someone was there, 4 = the person was checked, 8 and 16 = synced, 64 = a new key follows.
  const authData = async ({ rpId = new URL(origin).hostname, verified = true, counter = 0 }: Answer, extra = 0) =>
    concat(await sha256(utf8(rpId)), Uint8Array.of(1 | (verified ? 4 : 0) | 8 | 16 | extra), uint(counter, 4));
  const envelope = { id, rawId: id, type: "public-key" as const, clientExtensionResults: {} };

  return {
    id,
    async create(challenge: string, answer: Answer = {}) {
      const publicKey = cbor(
        new Map<number, unknown>([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, point.slice(1, 33)],
          [-3, point.slice(33)],
        ]),
      );
      const data = concat(await authData(answer, 64), new Uint8Array(16), uint(16, 2), credentialId, publicKey);
      const attestation = cbor(
        new Map<string, unknown>([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", data],
        ]),
      );
      return {
        ...envelope,
        response: {
          clientDataJSON: bytesToBase64Url(clientData("webauthn.create", challenge, answer.origin ?? origin)),
          attestationObject: bytesToBase64Url(attestation),
          transports: ["internal"],
        },
      };
    },
    async sign(challenge: string, answer: Answer = {}) {
      const data = await authData(answer);
      const client = clientData("webauthn.get", challenge, answer.origin ?? origin);
      const signed = concat(data, await sha256(client)) as Uint8Array<ArrayBuffer>;
      const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, signed);
      return {
        ...envelope,
        response: {
          clientDataJSON: bytesToBase64Url(client),
          authenticatorData: bytesToBase64Url(data),
          signature: bytesToBase64Url(toDer(new Uint8Array(signature))),
          userHandle: bytesToBase64Url(utf8(answer.userId ?? userId)),
        },
      };
    },
  };
}
