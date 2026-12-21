import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "../app";
import type { Client } from "../schemas/client";

// What the machine endpoints under /realms/{realm}/oauth share: how they answer errors, and how they tell who is calling.

// Token responses carry credentials: nothing may cache them. Browser apps call these cross-origin without cookies, so any
// origin may read the answer; what protects the endpoint is the code, verifier, or secret in the request.
export const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };
export const CORS = { "Access-Control-Allow-Origin": "*" };

export type OAuthContext = Context<AppEnv>;

export function fail(
  c: OAuthContext,
  status: ContentfulStatusCode,
  error: string,
  description: string,
  headers: Record<string, string> = {},
) {
  c.set("auditReason", error); // the audit event for this request reads it back
  return c.json({ error, error_description: description }, status, { ...NO_STORE, ...CORS, ...headers });
}

/** Form values are strings; a repeated parameter ("code=a&code=b") is refused rather than guessed at. */
export const single = (form: Record<string, unknown>, name: string): string | undefined | null => {
  const value = form[name];
  if (Array.isArray(value)) return null;
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** RFC 6749 §2.3.1: the id and secret in a Basic header are form-url-encoded before being base64'd. */
const formDecode = (value: string) => decodeURIComponent(value.replace(/\+/g, " "));

function readBasic(header: string): { id: string; secret: string } | null {
  const match = header.trim().match(/^Basic\s+([A-Za-z0-9+/=_-]+)$/i);
  if (!match) return null;
  try {
    const decoded = atob(match[1]);
    const colon = decoded.indexOf(":");
    if (colon < 0) return null;
    return { id: formDecode(decoded.slice(0, colon)), secret: formDecode(decoded.slice(colon + 1)) };
  } catch {
    return null;
  }
}

export type Authenticated = { client: Client } | { response: Response };

/** Who is calling? Supports client_secret_basic, client_secret_post, and none (public clients, which rely on PKCE). */
export async function authenticate(c: OAuthContext, form: Record<string, unknown>): Promise<Authenticated> {
  const header = c.req.header("authorization");
  const basic = header ? readBasic(header) : null;
  const bodyId = single(form, "client_id");
  const bodySecret = single(form, "client_secret");
  if (bodyId === null || bodySecret === null)
    return { response: fail(c, 400, "invalid_request", "A parameter was sent more than once.") };
  if (header && !basic)
    return {
      response: fail(c, 401, "invalid_client", "The Authorization header is malformed.", {
        "WWW-Authenticate": 'Basic realm="oauth"',
      }),
    };
  if (basic && bodySecret)
    return { response: fail(c, 400, "invalid_request", "Use one client authentication method, not two.") };
  if (basic && bodyId && bodyId !== basic.id)
    return {
      response: fail(c, 401, "invalid_client", "client_id does not match the credentials.", {
        "WWW-Authenticate": 'Basic realm="oauth"',
      }),
    };

  const clientId = basic?.id ?? bodyId;
  const secret = basic?.secret ?? bodySecret;
  if (clientId) c.set("auditClientId", clientId.slice(0, 128));
  const challenge: Record<string, string> = basic ? { "WWW-Authenticate": 'Basic realm="oauth"' } : {};
  const rejected = (description: string) => ({ response: fail(c, 401, "invalid_client", description, challenge) });
  if (!clientId) return rejected("Client authentication is required: send client_id.");

  const client = await c.var.repositories.clients.findByClientId(clientId);
  // The same answer, whether the client is missing, disabled, or the secret is wrong, so this cannot be used to look clients up.
  if (!client || client.status !== "enabled") return rejected("Client authentication failed.");
  if (client.type === "confidential") {
    if (!secret || !(await c.var.repositories.clients.verifySecret(client.id, secret)))
      return rejected("Client authentication failed.");
  } else if (secret) {
    return rejected("Client authentication failed.");
  }
  return { client };
}
