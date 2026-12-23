import { base64UrlToBytes } from "./secret";

const MAX_LENGTH = 8192;

/**
 * Reads a request object: the `request` parameter, an authorization request packed into a JWT (OpenID Connect Core section 6.1).
 * Only unsigned ones (`alg: none`) are accepted. They prove nothing about who made them, so every parameter inside is checked
 * exactly as if it had been in the address. A signed one is refused, because accepting it would suggest its signature was
 * checked. Null when it cannot be used.
 */
export function readRequestObject(raw: string): Record<string, string> | null {
  if (raw.length > MAX_LENGTH) return null;
  const parts = raw.split(".");
  if (parts.length !== 3 || parts[2] !== "") return null;
  let header: unknown;
  let payload: unknown;
  try {
    [header, payload] = parts
      .slice(0, 2)
      .map((part) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(base64UrlToBytes(part))));
  } catch {
    return null;
  }
  if ((header as { alg?: unknown } | null)?.alg !== "none") return null;
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  // Section 6.1: a request object must not contain another one.
  if ("request" in payload || "request_uri" in payload) return null;
  // Parameters are text in an address; in JSON `max_age` is a number and `claims` an object.
  return Object.fromEntries(
    Object.entries(payload)
      .filter(([, value]) => value !== null)
      .map(([name, value]) => [name, typeof value === "string" ? value : JSON.stringify(value)]),
  );
}
