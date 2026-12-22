import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { AppEnv, Repositories } from "../app";
import { AuditEventRepository } from "../repositories/audit-events";
import { AuthorizationCodeRepository } from "../repositories/authorization-codes";
import { ClientRepository } from "../repositories/clients";
import { EmailCodeRepository } from "../repositories/email-codes";
import { IdentityProviderRepository } from "../repositories/identity-providers";
import { InvitationRepository } from "../repositories/invitations";
import { PasswordResetRepository } from "../repositories/password-resets";
import { MfaFactorRepository, MfaRecoveryRepository } from "../repositories/mfa";
import { LoginSessionRepository } from "../repositories/login-sessions";
import { RealmDomainLookupRepository } from "../repositories/realm-domain-lookup";
import { RealmDomainRepository } from "../repositories/realm-domains";
import { RealmRepository } from "../repositories/realms";
import { RefreshTokenRepository } from "../repositories/refresh-tokens";
import { SetupLinkRepository } from "../repositories/setup-links";
import { SigningKeyRepository } from "../repositories/signing-keys";
import { RoleRepository } from "../repositories/roles";
import { SsoSessionRepository } from "../repositories/sso-sessions";
import { UserRepository } from "../repositories/users";
import { audit } from "../lib/audit";
import { hasUsableKeySecret } from "../lib/jwt";
import { errorPage, NO_BRANDING } from "../views/pages";
import { renderPage } from "../views/respond";

// The only places that turn bindings into request context. Route handlers use c.var.repositories and never see `env.DB` or the secret.

/** Makes the (unscoped) realm repository available to every handler. */
export const withRepositories = createMiddleware<AppEnv>(async (c, next) => {
  c.set("repositories", { realms: new RealmRepository(c.env.DB) } as Repositories);
  c.set("signingSecret", hasUsableKeySecret(c.env.SIGNING_KEY_SECRET) ? c.env.SIGNING_KEY_SECRET : null);
  await next();
});

/** For POST /discover: the lookup from an email domain to its realm, which by its nature is not bound to one realm. */
export const withDomainLookup = createMiddleware<AppEnv>(async (c, next) => {
  c.set("domainLookup", new RealmDomainLookupRepository(c.env.DB));
  await next();
});

/**
 * What the nightly audit archive reads, for jobs that run outside a request (so there is no c.var). Like the middleware
 * below, this is where the DB binding becomes repositories: each audit log is built for exactly one realm.
 */
export const auditArchiveSources = (env: Env) => ({
  realms: new RealmRepository(env.DB),
  auditLogOf: (realmId: string) => new AuditEventRepository(env.DB, realmId),
});

/** What the daily key rotation needs, for the same reason. */
export const signingKeySources = (env: Env) => ({
  ...auditArchiveSources(env),
  keysOf: (realmId: string) => new SigningKeyRepository(env.DB, realmId),
});

type NotFound = (c: Context<AppEnv>, name: string) => Response | Promise<Response>;

/**
 * Resolves :realm from the URL and builds realm-scoped repositories from the realm's id. An unknown realm is answered
 * by `notFound` before any handler runs, and a handler cannot name a different realm.
 */
const realmScope = (notFound: NotFound) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const name = c.req.param("realm") ?? "";
    const realm = await c.var.repositories.realms.getByName(name);
    if (!realm) return notFound(c, name);
    c.set("realm", realm);
    const auditLog = new AuditEventRepository(c.env.DB, realm.id);
    c.set("repositories", {
      ...c.var.repositories,
      users: new UserRepository(c.env.DB, realm.id),
      clients: new ClientRepository(c.env.DB, realm.id),
      sessions: new LoginSessionRepository(c.env.DB, realm.id),
      codes: new AuthorizationCodeRepository(c.env.DB, realm.id),
      keys: new SigningKeyRepository(c.env.DB, realm.id),
      refreshTokens: new RefreshTokenRepository(c.env.DB, realm.id),
      invitations: new InvitationRepository(c.env.DB, realm.id),
      passwordResets: new PasswordResetRepository(c.env.DB, realm.id),
      emailCodes: new EmailCodeRepository(c.env.DB, realm.id),
      audit: auditLog,
      mfa: new MfaFactorRepository(c.env.DB, realm.id),
      mfaRecovery: new MfaRecoveryRepository(c.env.DB, realm.id),
      ssoSessions: new SsoSessionRepository(c.env.DB, realm.id),
      roles: new RoleRepository(c.env.DB, realm.id),
      identityProviders: new IdentityProviderRepository(c.env.DB, realm.id),
      realmDomains: new RealmDomainRepository(c.env.DB, realm.id),
      setupLinks: new SetupLinkRepository(c.env.DB, realm.id),
    });
    c.set("record", (event) => audit(c, auditLog, event));
    await next();
  });

/** For the admin API: an unknown realm is a JSON 404. */
export const withRealmScope = realmScope((c, name) =>
  c.json({ error: { code: "realm_not_found", message: `Realm "${name}" does not exist.` } }, 404),
);

/** For pages a person sees in a browser: an unknown realm is an HTML page. */
export const withHtmlRealmScope = realmScope((c) =>
  renderPage(
    c,
    errorPage({
      title: "Page not found",
      message: "We couldn't find this sign-in page. Check the link and try again.",
    }),
    NO_BRANDING,
    { status: 404 },
  ),
);
