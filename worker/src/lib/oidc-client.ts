// The relying-party half of OpenID Connect: what this Worker does when it signs people in through someone else's provider.
// Authorization code flow with PKCE (S256), nothing else. Every check the specification requires of the ID token is made here,
// and anything unexpected is a refusal: a sign-in that cannot be proven is not a sign-in.
import { isAcceptableEndpoint } from "../domain/identity-provider-rules";
import { verifyJwt, type PublicJwk } from "./jwt";
import { readLimited } from "./read-limited";
import { base64UrlToBytes, bytesToBase64Url, sha256Hex, timingSafeEqual } from "./secret";

/** Why a sign-in through a provider failed. The `code` goes to the audit log; the person sees one generic page. */
export class OidcError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type ProviderMetadata = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  tokenAuth: "basic" | "post";
};

const TIMEOUT_MS = 8000;
const MAX_BODY_BYTES = 256 * 1024;
const CLOCK_SKEW_SECONDS = 60;
const encoder = new TextEncoder();

/** One outbound request: no redirects followed, a time limit, and a size limit, since the address came from an administrator. */
async function call(url: string, init: RequestInit = {}): Promise<{ status: number; body: unknown }> {
  let response: Response;
  let bytes: Uint8Array | null;
  try {
    response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    bytes = await readLimited(response, MAX_BODY_BYTES); // the time limit covers the body too
  } catch {
    throw new OidcError("provider_unreachable", `Could not reach ${new URL(url).host}.`);
  }
  if (!bytes) throw new OidcError("provider_response_too_large", "The provider's answer was too large.");
  try {
    return { status: response.status, body: JSON.parse(new TextDecoder().decode(bytes)) as unknown };
  } catch {
    return { status: response.status, body: null };
  }
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** Reads the provider's discovery document. Its `issuer` must be exactly what the administrator configured. */
export async function discover(issuer: string): Promise<ProviderMetadata> {
  const { status, body } = await call(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`);
  const meta = record(body);
  if (status !== 200 || !meta)
    throw new OidcError("discovery_failed", "The provider's configuration could not be read.");
  if (meta.issuer !== issuer)
    throw new OidcError("issuer_mismatch", "The provider names a different issuer than the one configured.");
  const { authorization_endpoint: authorize, token_endpoint: token, jwks_uri: jwks } = meta;
  if (!isAcceptableEndpoint(authorize) || !isAcceptableEndpoint(token) || !isAcceptableEndpoint(jwks))
    throw new OidcError("discovery_invalid", "The provider's configuration has an endpoint that cannot be used.");
  const methods = Array.isArray(meta.token_endpoint_auth_methods_supported)
    ? meta.token_endpoint_auth_methods_supported
    : ["client_secret_basic"]; // the default the specification gives when the provider says nothing
  const tokenAuth = methods.includes("client_secret_basic")
    ? "basic"
    : methods.includes("client_secret_post")
      ? "post"
      : null;
  if (!tokenAuth)
    throw new OidcError("discovery_invalid", "The provider supports no client authentication method we can use.");
  return { issuer, authorizationEndpoint: authorize, tokenEndpoint: token, jwksUri: jwks, tokenAuth };
}

/** A fresh PKCE pair: the verifier is kept, the challenge goes to the provider. */
export async function newPkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(verifier)));
  return { verifier, challenge: bytesToBase64Url(digest) };
}

export function authorizationUrl(
  meta: ProviderMetadata,
  p: {
    clientId: string;
    redirectUri: string;
    scopes: string;
    state: string;
    nonce: string;
    challenge: string;
    loginHint?: string | null;
  },
): string {
  const url = new URL(meta.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", p.clientId);
  url.searchParams.set("redirect_uri", p.redirectUri);
  url.searchParams.set("scope", p.scopes);
  url.searchParams.set("state", p.state);
  url.searchParams.set("nonce", p.nonce);
  url.searchParams.set("code_challenge", p.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (p.loginHint) url.searchParams.set("login_hint", p.loginHint);
  return url.toString();
}

/** Trades the one-time code for the ID token. */
export async function exchangeCode(
  meta: ProviderMetadata,
  p: { code: string; verifier: string; clientId: string; clientSecret: string; redirectUri: string },
): Promise<string> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code: p.code,
    redirect_uri: p.redirectUri,
    code_verifier: p.verifier,
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
  };
  if (meta.tokenAuth === "basic")
    // RFC 6749 §2.3.1: the id and secret are form-encoded before they are joined and base64'd.
    headers.Authorization = `Basic ${btoa(`${encodeURIComponent(p.clientId)}:${encodeURIComponent(p.clientSecret)}`)}`;
  else {
    form.set("client_id", p.clientId);
    form.set("client_secret", p.clientSecret);
  }
  const { status, body } = await call(meta.tokenEndpoint, { method: "POST", headers, body: form });
  const answer = record(body);
  if (status !== 200 || !answer || typeof answer.id_token !== "string")
    throw new OidcError("token_exchange_failed", "The provider did not accept the sign-in code.");
  return answer.id_token;
}

export type FederatedProfile = { subject: string; email: string; name: string | null };

const decodePart = (part: string): unknown => JSON.parse(new TextDecoder().decode(base64UrlToBytes(part)));

/**
 * Verifies the ID token the provider issued and returns who it is about. RS256 only. The email must be one the provider says
 * it has verified (a boolean `true`, not a string): linking by an unverified address would let anyone claim someone else's account.
 */
export async function verifyIdToken(
  idToken: string,
  meta: ProviderMetadata,
  expected: { clientId: string; nonce: string },
  now = Math.floor(Date.now() / 1000),
): Promise<FederatedProfile> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new OidcError("id_token_malformed", "The ID token is not a JWT.");
  let kid: unknown;
  try {
    const header = record(decodePart(parts[0]));
    if (header?.alg !== "RS256") throw new OidcError("id_token_alg", "The ID token is not signed with RS256.");
    kid = header.kid;
  } catch (error) {
    if (error instanceof OidcError) throw error;
    throw new OidcError("id_token_malformed", "The ID token cannot be read.");
  }
  if (typeof kid !== "string" || !kid) throw new OidcError("id_token_kid", "The ID token names no signing key.");

  const { status, body } = await call(meta.jwksUri, { headers: { Accept: "application/json" } });
  const keys = record(body)?.keys;
  const jwk = Array.isArray(keys)
    ? keys
        .map(record)
        .find(
          (key) =>
            key?.kid === kid &&
            key.kty === "RSA" &&
            typeof key.n === "string" &&
            typeof key.e === "string" &&
            (key.use === undefined || key.use === "sig"),
        )
    : undefined;
  if (status !== 200 || !jwk) throw new OidcError("signing_key_unknown", "The provider has no key for this ID token.");
  const verified = await verifyJwt(idToken, {
    kty: "RSA",
    kid,
    use: "sig",
    alg: "RS256",
    n: jwk.n as string,
    e: jwk.e as string,
  } satisfies PublicJwk);
  if (!verified) throw new OidcError("id_token_signature", "The ID token's signature is not valid.");

  const claims = verified.payload;
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== meta.issuer) throw new OidcError("id_token_issuer", "The ID token comes from a different issuer.");
  if (!aud.includes(expected.clientId) || (aud.length > 1 && claims.azp !== expected.clientId))
    throw new OidcError("id_token_audience", "The ID token was issued for a different client.");
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_SECONDS <= now)
    throw new OidcError("id_token_expired", "The ID token has expired.");
  if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf - CLOCK_SKEW_SECONDS > now))
    throw new OidcError("id_token_not_yet_valid", "The ID token is not valid yet.");
  if (typeof claims.iat !== "number" || claims.iat - 300 > now)
    throw new OidcError("id_token_iat", "The ID token claims to be issued in the future.");
  if (typeof claims.nonce !== "string" || !timingSafeEqual(claims.nonce, expected.nonce))
    throw new OidcError("id_token_nonce", "The ID token does not answer this sign-in.");
  if (typeof claims.sub !== "string" || claims.sub.length < 1 || claims.sub.length > 255)
    throw new OidcError("id_token_subject", "The ID token has no usable subject.");
  if (typeof claims.email !== "string" || !claims.email.includes("@") || claims.email.length > 254)
    throw new OidcError("email_missing", "The provider did not share an email address.");
  if (claims.email_verified !== true)
    throw new OidcError("email_unverified", "The provider has not verified this email address.");
  return {
    subject: claims.sub,
    email: claims.email.trim().toLowerCase(),
    name: typeof claims.name === "string" && claims.name.trim() ? claims.name.trim().slice(0, 100) : null,
  };
}

/** SHA-256 hex of a state value: what is stored, so a leaked row cannot be replayed. */
export const hashState = (state: string) => sha256Hex(state);
