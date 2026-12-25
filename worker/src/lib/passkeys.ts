import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { base64UrlToBytes, bytesToBase64Url } from "./secret";

// Passkeys (WebAuthn). The authenticator must check the person each time (a fingerprint, face or PIN), so a passkey is two
// factors at once: the device, and the person. Browsers tie a passkey to the host it was made on, so a look-alike site gets
// nothing, and moving Authflared to another host means enrolling again.

/** A passkey as it is stored. */
export type StoredPasskey = {
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string[];
};

/** Where the browser is: `origin` is the address in the bar, and its host is what passkeys are tied to. */
const relyingParty = (origin: string) => ({ origin, id: new URL(origin).hostname });
const transportsOf = (passkey: Pick<StoredPasskey, "transports">) => passkey.transports as AuthenticatorTransport[];

/** What the browser needs to create a passkey. `existing` keeps the same authenticator from being enrolled twice. */
export const creationOptions = (
  origin: string,
  realmName: string,
  user: { id: string; email: string; displayName?: string | null },
  existing: Pick<StoredPasskey, "credentialId" | "transports">[],
) =>
  generateRegistrationOptions({
    rpID: relyingParty(origin).id,
    rpName: realmName,
    userID: new TextEncoder().encode(user.id),
    userName: user.email,
    userDisplayName: user.displayName ?? user.email,
    attestationType: "none",
    excludeCredentials: existing.map((passkey) => ({ id: passkey.credentialId, transports: transportsOf(passkey) })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });

/** What the browser needs to sign in. It names no passkeys, so it says nothing about which accounts have one. */
export const requestOptions = (origin: string) =>
  generateAuthenticationOptions({ rpID: relyingParty(origin).id, userVerification: "required" });

/** The new passkey, or null when the answer does not hold up. */
export async function verifyCreation(
  origin: string,
  challenge: string,
  response: unknown,
): Promise<(StoredPasskey & { synced: boolean }) | null> {
  try {
    const { verified, registrationInfo } = await verifyRegistrationResponse({
      response: response as RegistrationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: relyingParty(origin).id,
      requireUserVerification: true,
    });
    if (!verified) return null;
    const { credential, credentialDeviceType } = registrationInfo;
    return {
      credentialId: credential.id,
      publicKey: bytesToBase64Url(credential.publicKey),
      counter: credential.counter,
      transports: credential.transports ?? [],
      synced: credentialDeviceType === "multiDevice",
    };
  } catch {
    return null;
  }
}

/** The passkey an answer claims to come from, and the user it names. Nothing is proven until verifyRequest says so. */
export function claimedPasskey(response: unknown): { credentialId: string; userId: string } | null {
  const { id, response: inner } = (response ?? {}) as { id?: unknown; response?: { userHandle?: unknown } };
  if (typeof id !== "string" || !id || id.length > 1400 || typeof inner?.userHandle !== "string") return null;
  try {
    return { credentialId: id, userId: new TextDecoder().decode(base64UrlToBytes(inner.userHandle)) };
  } catch {
    return null;
  }
}

/** The authenticator's new counter when the signature is right, otherwise null. A counter that went backwards is refused. */
export async function verifyRequest(
  origin: string,
  challenge: string,
  response: unknown,
  passkey: StoredPasskey,
): Promise<{ counter: number } | null> {
  try {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response: response as AuthenticationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: relyingParty(origin).id,
      requireUserVerification: true,
      credential: {
        id: passkey.credentialId,
        publicKey: base64UrlToBytes(passkey.publicKey) as Uint8Array<ArrayBuffer>,
        counter: passkey.counter,
        transports: transportsOf(passkey),
      },
    });
    return verified ? { counter: authenticationInfo.newCounter } : null;
  } catch {
    return null;
  }
}
