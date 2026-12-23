import type { Context } from "hono";
import type { AppEnv } from "../app";
import { issuerOf } from "./issuer";
import { verifyJwtWithKeys } from "./jwt";

export type AccessTokenClaims = {
  iss: string;
  sub: string;
  clientId: string;
  scope: string;
  exp: number;
  iat: number | null;
  nbf: number | null;
  jti: string | null;
  sid: string | null;
  /** Claims to answer with at UserInfo beyond those of the scope: the application asked for them by name. */
  userinfoClaims: string[];
};

const text = (value: unknown) => (typeof value === "string" ? value : null);
const seconds = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

/**
 * Checks an access token THIS realm issued: its signature (the realm's own keys only), type, issuer, audience, and
 * lifetime. Says nothing about whether the sign-in, user or client behind it is still allowed; callers check that, because
 * what counts differs (a person's token, a service client's token). Needs withRealmScope to have run first.
 */
export async function readAccessToken(c: Context<AppEnv>, token: string): Promise<AccessTokenClaims | null> {
  const secret = c.var.signingSecret;
  const realm = c.var.realm;
  if (!secret || realm.status !== "active") return null;

  const verified = await verifyJwtWithKeys(token, await c.var.repositories.keys.publicKeys(secret));
  if (!verified || verified.header.typ !== "at+jwt") return null;

  const {
    iss,
    sub,
    aud,
    client_id: clientId,
    scope,
    exp,
    nbf,
    iat,
    jti,
    sid,
    userinfo_claims: asked,
  } = verified.payload;
  const now = Math.floor(Date.now() / 1000);
  const audiences = Array.isArray(aud) ? aud : [aud];
  const notBefore = seconds(nbf);
  if (
    iss !== issuerOf(c.req.url, realm.name) ||
    typeof sub !== "string" ||
    typeof clientId !== "string" ||
    !audiences.includes(clientId) ||
    typeof scope !== "string" ||
    typeof exp !== "number" ||
    exp <= now ||
    (nbf !== undefined && (notBefore === null || notBefore > now))
  )
    return null;
  return {
    iss,
    sub,
    clientId,
    scope,
    exp,
    iat: seconds(iat),
    nbf: notBefore,
    jti: text(jti),
    sid: text(sid),
    userinfoClaims: Array.isArray(asked) ? asked.filter((name) => typeof name === "string") : [],
  };
}
