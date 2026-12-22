import { OpenAPIHono } from "@hono/zod-openapi";
import type { AuditEventRepository } from "./repositories/audit-events";
import type { AuthorizationCodeRepository } from "./repositories/authorization-codes";
import type { EmailCodeRepository } from "./repositories/email-codes";
import type { ClientRepository } from "./repositories/clients";
import type { IdentityProviderRepository } from "./repositories/identity-providers";
import type { InvitationRepository } from "./repositories/invitations";
import type { LoginSessionRepository } from "./repositories/login-sessions";
import type { PasswordResetRepository } from "./repositories/password-resets";
import type { MfaFactorRepository, MfaRecoveryRepository } from "./repositories/mfa";
import type { RefreshTokenRepository } from "./repositories/refresh-tokens";
import type { RoleRepository } from "./repositories/roles";
import type { SetupLinkRepository } from "./repositories/setup-links";
import type { SsoSessionRepository } from "./repositories/sso-sessions";
import type { SigningKeyRepository } from "./repositories/signing-keys";
import type { RealmDomainLookupRepository } from "./repositories/realm-domain-lookup";
import type { RealmDomainRepository } from "./repositories/realm-domains";
import type { RealmRepository } from "./repositories/realms";
import type { UserRepository } from "./repositories/users";
import type { NewAuditEvent } from "./schemas/audit";
import type { Client } from "./schemas/client";
import type { Realm } from "./schemas/realm";
import type { User } from "./schemas/user";

// What handlers can read from the request context. `realms` is set for every /api request. `realm` and `users`
// are set only under a /…/realms/:realm/… route, by withRealmScope, and the scoped repositories are bound to that one
// realm. `admin` is the signed-in administrator, set by requireAdmin for every protected /api route.
/**
 * Every repository a handler can use, all built by middleware. `realms` is always present. The rest are bound to the one
 * realm in the URL and exist only on realm-scoped routes (see withRealmScope), which is where handlers that use them live.
 */
export type Repositories = {
  realms: RealmRepository;
  users: UserRepository;
  clients: ClientRepository;
  sessions: LoginSessionRepository;
  codes: AuthorizationCodeRepository;
  keys: SigningKeyRepository;
  refreshTokens: RefreshTokenRepository;
  invitations: InvitationRepository;
  passwordResets: PasswordResetRepository;
  emailCodes: EmailCodeRepository;
  audit: AuditEventRepository;
  mfa: MfaFactorRepository;
  mfaRecovery: MfaRecoveryRepository;
  ssoSessions: SsoSessionRepository;
  roles: RoleRepository;
  identityProviders: IdentityProviderRepository;
  realmDomains: RealmDomainRepository;
  setupLinks: SetupLinkRepository;
};

export type AppEnv = {
  Bindings: Env;
  Variables: {
    repositories: Repositories;
    realm: Realm;
    // The Worker secret that protects signing keys, or null when it is missing or too short. Set for every request, so
    // handlers never read the env binding; each one decides how to fail when it is null.
    signingSecret: string | null;
    // Writes an audit event to this realm's log, stamped with the request's IP, country and user agent. Never throws.
    record: (event: NewAuditEvent) => Promise<void>;
    // Set by the OAuth token routes so the audit event for the request can say who and what, whatever path answered.
    auditReason?: string;
    auditUser?: { id: string; email: string };
    auditClientId?: string;
    auditType?: string;
    admin: User;
    // The service client behind a verified client_credentials token, set by requireService.
    serviceClient: Client;
    // Set instead of `admin` when the admin API is called by a machine (a master-realm client holding admin:service-clients).
    machineAdmin?: Client;
    // Set by withDomainLookup on POST /discover only: the one cross-realm read of realm domains.
    domainLookup: RealmDomainLookupRepository;
  };
};

// Every router is built with this so request validation failures share one error shape.
export const createApp = () =>
  new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          {
            error: {
              code: "validation_error" as const,
              message: "The request is invalid.",
              issues: result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
            },
          },
          422,
        );
      }
    },
  });
