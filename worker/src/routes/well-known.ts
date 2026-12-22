import { createApp } from "../app";
import { getOpenIdConfigurationRoute } from "../contract/well-known";
import { issuerOf } from "../lib/issuer";

// OpenID Connect discovery, one document per realm. The realm in the URL decides the issuer, so two realms on one
// deployment are two independent identity providers to a relying party. The realm is resolved by withRealmScope.

export const wellKnownRoutes = createApp().openapi(getOpenIdConfigurationRoute, (c) => {
  const realm = c.var.realm;
  if (realm.status !== "active")
    return c.json({ error: { code: "realm_unavailable", message: `Realm "${realm.name}" is disabled.` } }, 404);

  const issuer = issuerOf(c.req.url, realm.name);
  const oauth = `${issuer}/oauth`;
  // Every realm issues refresh tokens (its refresh-token settings always apply), so offline_access is always on offer.
  return c.json(
    {
      issuer,
      authorization_endpoint: `${oauth}/authorize`,
      token_endpoint: `${oauth}/token`,
      userinfo_endpoint: `${oauth}/userinfo`,
      jwks_uri: `${oauth}/jwks`,
      revocation_endpoint: `${oauth}/revoke`,
      end_session_endpoint: `${oauth}/logout`,
      introspection_endpoint: `${oauth}/introspect`,
      introspection_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token", "client_credentials"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
      code_challenge_methods_supported: ["S256"],
      request_parameter_supported: false,
      request_uri_parameter_supported: false, // left out, it would mean true
      scopes_supported: ["openid", "profile", "email", "offline_access"],
      claims_supported: ["sub", "iss", "aud", "exp", "iat", "nonce", "auth_time", "email", "email_verified", "name"],
    },
    200,
    // Public metadata that browser-based clients read cross-origin. Short cache: realm settings can change.
    { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=60" },
  );
});
