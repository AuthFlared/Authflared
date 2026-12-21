// What an identity provider's settings may contain. The issuer is a URL an administrator types and this Worker then fetches
// from, so it is held to the same standard as any other address we call on someone's say-so.

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * An issuer must be a plain https origin or path: no credentials, query or fragment, and a real host name. IP addresses,
 * `localhost` and internal-looking suffixes are refused, so the Worker is never pointed at a machine on someone's network.
 * (A trailing slash is significant to OIDC: the issuer is compared to the provider's metadata character for character.)
 */
export function isAcceptableIssuer(value: string): boolean {
  if (value.length > 512) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.port) return false;
  if (value !== url.href && value !== url.href.replace(/\/$/, "")) return false; // no odd spellings: what is stored is what is compared
  const host = url.hostname.toLowerCase();
  if (host.includes(":") || IPV4.test(host) || host.startsWith("[")) return false;
  if (!host.includes(".") || host === "localhost") return false;
  return !/\.(local|localhost|internal|intranet|lan|home|corp)$/.test(host);
}

const SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]+$/; // RFC 6749 scope-token characters

/** The scopes to request, as the space-separated string that is stored. `openid` is always among them: this is OIDC. */
export function normalizeScopes(value: string): string | null {
  const scopes = [...new Set(value.split(/\s+/).filter(Boolean))];
  if (scopes.length === 0 || scopes.length > 20 || !scopes.every((scope) => SCOPE.test(scope))) return null;
  return (scopes.includes("openid") ? scopes : ["openid", ...scopes]).join(" ");
}

/** Where a provider sends the person back after they sign in: the address an administrator registers with the provider. */
export const callbackPath = (realm: string) => `/realms/${realm}/oauth/idp/callback`;

/** An endpoint a provider's metadata names: https, a public host name, no credentials. Paths and queries are normal here. */
export function isAcceptableEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return false;
  const host = url.hostname.toLowerCase();
  return !(
    host.includes(":") ||
    IPV4.test(host) ||
    host.startsWith("[") ||
    !host.includes(".") ||
    host === "localhost"
  );
}
