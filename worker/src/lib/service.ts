// What a service client (the client_credentials grant) may ever be allowed to do. A client's allow-list is stored in the
// database, but only names listed here are honoured, so a bad row cannot invent a capability.
export const SERVICE_SCOPES = ["users:invite", "users:reset_password", "permissions:read"] as const;
export type ServiceScope = (typeof SERVICE_SCOPES)[number];

/** Scopes only the master realm's clients may hold: they authorise calls to the admin API, not to a service. */
export const ADMIN_SERVICE_SCOPES = ["admin:service-clients"] as const;
/** The scope names a client of this realm may ever be allowed (stored in its allow-list). */
export const allowedScopeNames = (realmName: string): readonly string[] =>
  realmName === "master" ? ADMIN_SERVICE_SCOPES : SERVICE_SCOPES;

export const isServiceScope = (value: string): value is ServiceScope =>
  (SERVICE_SCOPES as readonly string[]).includes(value);

/** Service tokens are short lived: a caller fetches a fresh one when it needs it. */
export const SERVICE_TOKEN_TTL_SECONDS = 10 * 60;

/** How long an invitation link works. */
export const INVITATION_TTL_SECONDS = 7 * 24 * 60 * 60;

/** The least time between two reset emails to the same person, so the form cannot be used to flood an inbox. */
export const PASSWORD_RESET_COOLDOWN_SECONDS = 2 * 60;

/** How long a password reset link works. Short, because the person already has a way in and the link is a way around it. */
export const PASSWORD_RESET_TTL_SECONDS = 60 * 60;
