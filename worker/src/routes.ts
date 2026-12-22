import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "./app";
import { auditAdminActions } from "./middleware/audit-admin";
import { requireAdmin } from "./middleware/require-admin";
import { withDomainLookup, withHtmlRealmScope, withRealmScope, withRepositories } from "./middleware/repositories";
import { brandingImageFileRoutes, brandingImageRoutes } from "./routes/branding-images";
import { clientRoutes } from "./routes/clients";
import { emailCodeRoutes } from "./routes/oauth-email";
import { eventRoutes } from "./routes/events";
import { HEALTH_PATH, healthRoutes } from "./routes/health";
import { identityProviderRoutes } from "./routes/identity-providers";
import { invitationRoutes } from "./routes/invitations";
import { meRoutes } from "./routes/me";
import { permissionRoutes } from "./routes/permissions";
import { passwordResetRoutes } from "./routes/password-resets";
import { oauthLogoutRoutes } from "./routes/oauth-logout";
import { oauthAuthorizeRoutes } from "./routes/oauth-authorize";
import { oauthIdpRoutes } from "./routes/oauth-idp";
import { oauthIntrospectRoutes } from "./routes/oauth-introspect";
import { oauthLoginRoutes } from "./routes/oauth-login";
import { oauthMfaRoutes } from "./routes/oauth-mfa";
import { oauthTokenRoutes } from "./routes/oauth-token";
import { oauthUserinfoRoutes } from "./routes/oauth-userinfo";
import { discoveryRoutes, realmDomainRoutes } from "./routes/realm-domains";
import { realmRoutes } from "./routes/realms";
import { roleRoutes } from "./routes/roles";
import { sessionRoutes } from "./routes/sessions";
import { setupRoutes } from "./routes/setup";
import { signingKeyRoutes } from "./routes/signing-keys";
import { userRoutes } from "./routes/users";
import { versionRoutes } from "./routes/version";
import { wellKnownRoutes } from "./routes/well-known";

/**
 * Wires middleware and mounts every router. The order is part of the design: repositories and the signing secret first,
 * then admin auth, then admin auditing, then realm scoping, then the routes themselves. Handlers only ever read what these
 * middleware put on the context.
 */
export function registerRoutes(app: OpenAPIHono<AppEnv>) {
  // Repositories first: every /api handler reads them from the context instead of touching the DB binding.
  app.use("/api/*", withRepositories);
  // Everything under /api needs an admin token except the paths in PUBLIC_API_PATHS. Realm scoping below runs after it.
  app.use("/api/*", requireAdmin);
  // Then every change made through the admin API is written to the audit log, whether it worked or not.
  app.use("/api/*", auditAdminActions);
  app.use("/realms/*", withRepositories);
  // Realm-owned routes are scoped. The realm is resolved from the URL and the repositories are bound to its id.
  app.use("/api/realms/:realm/users", withRealmScope);
  app.use("/api/realms/:realm/users/*", withRealmScope);
  app.use("/api/realms/:realm/clients", withRealmScope);
  app.use("/api/realms/:realm/clients/*", withRealmScope);
  app.use("/api/realms/:realm/service-accounts", withRealmScope);
  app.use("/api/realms/:realm/roles", withRealmScope);
  app.use("/api/realms/:realm/roles/*", withRealmScope);
  app.use("/api/realms/:realm/identity-providers", withRealmScope);
  app.use("/api/realms/:realm/identity-providers/*", withRealmScope);
  app.use("/api/realms/:realm/domains", withRealmScope);
  app.use("/api/realms/:realm/domains/*", withRealmScope);
  app.use("/api/realms/:realm/sessions", withRealmScope);
  app.use("/api/realms/:realm/sessions/*", withRealmScope);
  app.use("/api/realms/:realm/signing-keys", withRealmScope);
  app.use("/api/realms/:realm/signing-keys/*", withRealmScope);
  app.use("/api/realms/:realm/events", withRealmScope);
  app.use("/api/realms/:realm/events/*", withRealmScope);
  app.use("/api/realms/:realm/branding/*", withRealmScope);
  app.use("/realms/:realm/branding/*", withRealmScope);
  app.use("/realms/:realm/.well-known/*", withRealmScope);
  // Pages a person sees answer an unknown realm in HTML; machine endpoints answer in JSON.
  app.use("/realms/:realm/oauth/authorize", withHtmlRealmScope);
  app.use("/realms/:realm/oauth/login", withHtmlRealmScope);
  app.use("/realms/:realm/oauth/mfa", withHtmlRealmScope);
  app.use("/realms/:realm/oauth/idp/*", withHtmlRealmScope);
  app.use("/realms/:realm/oauth/token", withRealmScope);
  app.use("/realms/:realm/oauth/revoke", withRealmScope);
  app.use("/realms/:realm/oauth/jwks", withRealmScope);
  app.use("/realms/:realm/oauth/userinfo", withRealmScope);
  app.use("/realms/:realm/oauth/introspect", withRealmScope);
  // Invitations: the machine endpoint answers in JSON, the page a person opens answers in HTML.
  app.use("/realms/:realm/invitations", withRealmScope);
  // Services ask what a set of roles may do. Always a live lookup: tokens carry role names, never permissions.
  app.use("/realms/:realm/permissions/resolve", withRealmScope);
  app.use("/realms/:realm/invite/:token", withHtmlRealmScope);
  // First-run setup, from the link a deployment prints.
  app.use("/realms/:realm/setup/:token", withHtmlRealmScope);
  // Password resets follow the same split: JSON for the application, HTML for the person.
  app.use("/realms/:realm/password-resets", withRealmScope);
  app.use("/realms/:realm/password-reset/:token", withHtmlRealmScope);
  app.use("/realms/:realm/forgot-password", withHtmlRealmScope);
  // Identifier-first sign-in: a public lookup from an email to its realm, before any realm is known.
  app.use("/discover", withDomainLookup);
  // Sign in with an emailed code: two browser POSTs next to the password form.
  app.use("/realms/:realm/oauth/email-code", withHtmlRealmScope);
  app.use("/realms/:realm/oauth/email-code/verify", withHtmlRealmScope);

  app.route(HEALTH_PATH, healthRoutes);
  app.route("/api/me", meRoutes);
  app.route("/api/version", versionRoutes);
  app.route("/api/realms", realmRoutes);
  app.route("/", userRoutes);
  app.route("/", clientRoutes);
  app.route("/", brandingImageRoutes);
  app.route("/", brandingImageFileRoutes);
  app.route("/", eventRoutes);
  app.route("/", roleRoutes);
  app.route("/", identityProviderRoutes);
  app.route("/", realmDomainRoutes);
  app.route("/", sessionRoutes);
  app.route("/", signingKeyRoutes);

  // Browser flows (sign-in). Plain Hono routes rather than OpenAPI ones: they answer with pages and redirects, not JSON.
  app.route("/", oauthAuthorizeRoutes);
  app.route("/", oauthLoginRoutes);
  app.route("/", oauthMfaRoutes);
  app.route("/", emailCodeRoutes);
  app.route("/", oauthIdpRoutes);
  app.route("/", oauthLogoutRoutes);
  app.route("/", oauthTokenRoutes);
  app.route("/", oauthUserinfoRoutes);
  app.route("/", oauthIntrospectRoutes);
  app.route("/", invitationRoutes);
  app.route("/", passwordResetRoutes);
  app.route("/", setupRoutes);
  app.route("/", permissionRoutes);
  app.route("/", wellKnownRoutes);
  app.route("/", discoveryRoutes);
}
