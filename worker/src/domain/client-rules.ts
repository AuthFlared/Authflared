import type { Client } from "../schemas/client";

type Issue = { path: string; message: string };

/** Everything the rules look at. The same shape for a new client and for an existing one with a patch applied. */
export type ClientState = Pick<Client, "type" | "redirectUris" | "grantTypes" | "requirePkce">;

/** A web redirect: https, or http for localhost. No fragment, no wildcard. */
export function isWebRedirectUri(value: string): boolean {
  try {
    const url = new URL(value);
    const local = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
    return (url.protocol === "https:" || local) && !url.hash && !value.includes("*");
  } catch {
    return false;
  }
}

/**
 * A native-app redirect (RFC 8252 section 7.1): a private-use scheme written as a reverse domain name (at least two lowercase
 * labels), with a path and nothing else, e.g. `com.example.app:/oauth-callback`. Not `myapp:` (one label), not
 * `myapp://host/...`, and never a scheme whose first label is `javascript`, `data`, `file` and the like.
 */
export const PRIVATE_SCHEME =
  /^(?!(?:javascript|vbscript|data|file|blob|about|https?)\.)[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/;
export function isPrivateSchemeRedirectUri(value: string): boolean {
  if (value.includes("*") || value.includes("#") || value.includes("\\")) return false;
  const match = value.match(/^([a-z0-9.+-]+):(\/(?!\/)[A-Za-z0-9._~\-/%]*)(\?[^#]*)?$/);
  if (!match || !PRIVATE_SCHEME.test(match[1]) || match[2] === "/") return false;
  try {
    const url = new URL(value);
    return url.protocol === `${match[1]}:` && url.host === "" && url.pathname === match[2];
  } catch {
    return false;
  }
}

/** Whether a redirect URI may be registered at all (the client-type rule is in clientRuleIssues). */
export const isValidRedirectUri = (value: string) => isWebRedirectUri(value) || isPrivateSchemeRedirectUri(value);

/**
 * Whether a client ID looks like a user's id (a UUID). A service token's subject is its client ID, and a person's is their user
 * id, so a client named after a person could be taken for them by an API that only reads `sub`.
 */
export const looksLikeUserId = (clientId: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientId);

/** A service account: confidential, and the client_credentials grant is all it does. A machine, not an application people sign in to. */
export const isServiceClient = (client: Pick<Client, "type" | "grantTypes">) =>
  client.type === "confidential" && client.grantTypes.length === 1 && client.grantTypes[0] === "client_credentials";

/** Fills in what a client gets when the administrator leaves a field out. */
export const withDefaults = <T extends Partial<ClientState>>(input: T) => ({
  ...input,
  redirectUris: input.redirectUris ?? [],
  grantTypes: input.grantTypes ?? ["authorization_code", "refresh_token"],
  requirePkce: input.requirePkce ?? true,
});

/**
 * Rules that involve more than one field, so the schema alone cannot check them. Returns the problems found
 * (empty when the client is valid). Used before creating a client and, with the patch merged in, before updating.
 */
export function clientRuleIssues(state: ClientState): Issue[] {
  const issues: Issue[] = [];
  const { grantTypes, redirectUris } = state;

  if (grantTypes.length === 0) issues.push({ path: "grantTypes", message: "Choose at least one grant type." });
  if (new Set(grantTypes).size !== grantTypes.length)
    issues.push({ path: "grantTypes", message: "Grant types must not repeat." });
  if (new Set(redirectUris).size !== redirectUris.length)
    issues.push({ path: "redirectUris", message: "Redirect URIs must not repeat." });
  if (grantTypes.includes("refresh_token") && !grantTypes.includes("authorization_code")) {
    issues.push({ path: "grantTypes", message: "The refresh token grant needs the authorization code grant." });
  }
  if (grantTypes.includes("authorization_code") && redirectUris.length === 0) {
    issues.push({
      path: "redirectUris",
      message: "Add at least one redirect URI to use the authorization code grant.",
    });
  }
  // Private-use schemes can be claimed by any app on a phone, so a code sent to one is only safe with PKCE and no client secret:
  // only public clients (which must use PKCE) may register them.
  if (redirectUris.some(isPrivateSchemeRedirectUri) && state.type !== "public") {
    issues.push({
      path: "redirectUris",
      message: "An app link (reverse-domain scheme) can only be used by a public client (a mobile app that uses PKCE).",
    });
  }
  if (state.type === "public") {
    if (grantTypes.includes("client_credentials"))
      issues.push({ path: "grantTypes", message: "Public clients cannot use the client credentials grant." });
    if (!state.requirePkce) issues.push({ path: "requirePkce", message: "Public clients must require PKCE." });
  }
  return issues;
}
