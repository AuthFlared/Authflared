import { sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { RequestedClaims } from "../lib/claims";
import type { Client } from "../schemas/client";
import type { Realm, RealmBranding } from "../schemas/realm";
import type { User } from "../schemas/user";

/**
 * The Drizzle view of the database. `migrations/*.sql` stays the source of truth (it is what `wrangler d1 migrations apply`
 * runs); this file mirrors it so queries are typed. test/unit/schema.test.ts fails if the two disagree, column by column
 * and default by default.
 *
 * Only repositories may import this file (see test/unit/architecture.test.ts). Property names are the API's camelCase field
 * names, so a validated request body can be passed straight to insert().values() and update().set().
 */

/** Timestamps are Unix seconds; the database fills them in. */
const now = sql`(strftime('%s', 'now'))`;
const seconds = (column: string) => integer(column);
const createdAt = () => integer("created_at").notNull().default(now);
const flag = (column: string) => integer(column, { mode: "boolean" });

// migrations/0001_create_realms.sql
export const realms = sqliteTable("realms", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  displayName: text("display_name").notNull(),
  status: text("status", { enum: ["active", "disabled"] })
    .notNull()
    .default("active"),
  logoUrl: text("logo_url"),
  accentColor: text("accent_color"),
  // migrations/0018_realm_branding.sql: the default sign-in page design (see schemas/realm.ts RealmBrandingSchema)
  branding: text("branding", { mode: "json" }).$type<RealmBranding | null>(),
  requireMfa: flag("require_mfa").notNull().default(false),
  allowRegistration: flag("allow_registration").notNull().default(false),
  passwordMinLength: integer("password_min_length").notNull().default(12),
  loginMethods: text("login_methods", { mode: "json" }).$type<Realm["loginMethods"]>().notNull().default(["password"]),
  allowedEmailDomains: text("allowed_email_domains", { mode: "json" }).$type<string[]>().notNull().default([]),
  sessionIdleTimeout: integer("session_idle_timeout").notNull().default(1800),
  sessionMaxLifetime: integer("session_max_lifetime").notNull().default(28800),
  accessTokenTtl: integer("access_token_ttl").notNull().default(900),
  refreshTokenTtl: integer("refresh_token_ttl").notNull().default(2592000),
  refreshTokenRotation: flag("refresh_token_rotation").notNull().default(true),
  emailProvider: text("email_provider", { enum: ["none", "resend", "ses", "smtp"] })
    .notNull()
    .default("none"),
  emailFrom: text("email_from"),
  emailSettings: text("email_settings", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
  settings: text("settings", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
  // migrations/0021_signing_key_rotation.sql
  signingKeyRotationDays: integer("signing_key_rotation_days"),
  createdAt: createdAt(),
  updatedAt: integer("updated_at").notNull().default(now),
});

// migrations/0002_create_users.sql, 0004_login.sql
export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  email: text("email").notNull(),
  emailVerified: flag("email_verified").notNull().default(false),
  displayName: text("display_name").notNull(),
  status: text("status", { enum: ["active", "invited", "disabled"] })
    .$type<User["status"]>()
    .notNull()
    .default("invited"),
  mfaEnrolled: flag("mfa_enrolled").notNull().default(false),
  lastActiveAt: seconds("last_active_at"),
  attributes: text("attributes", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
  createdAt: createdAt(),
  updatedAt: integer("updated_at").notNull().default(now),
  passwordHash: text("password_hash"),
  passwordUpdatedAt: seconds("password_updated_at"),
  failedLoginCount: integer("failed_login_count").notNull().default(0),
  lockedUntil: seconds("locked_until"),
});

// migrations/0003_create_clients.sql, 0007_service_access_and_invitations.sql, 0008_client_branding.sql
export const clients = sqliteTable("clients", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  clientId: text("client_id").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  protocol: text("protocol", { enum: ["oidc", "oauth2"] })
    .$type<Client["protocol"]>()
    .notNull()
    .default("oidc"),
  type: text("client_type", { enum: ["confidential", "public"] })
    .$type<Client["type"]>()
    .notNull()
    .default("confidential"),
  status: text("status", { enum: ["enabled", "disabled"] })
    .$type<Client["status"]>()
    .notNull()
    .default("enabled"),
  redirectUris: text("redirect_uris", { mode: "json" }).$type<string[]>().notNull().default([]),
  grantTypes: text("grant_types", { mode: "json" })
    .$type<Client["grantTypes"]>()
    .notNull()
    .default(["authorization_code"]),
  requirePkce: flag("require_pkce").notNull().default(true),
  secretHash: text("secret_hash"),
  secretLast4: text("secret_last4"),
  secretRotatedAt: seconds("secret_rotated_at"),
  createdAt: createdAt(),
  updatedAt: integer("updated_at").notNull().default(now),
  serviceScopes: text("service_scopes").notNull().default("[]"),
  /** JSON text. Parsed and validated by ClientRepository, which drops anything that no longer passes the rules. */
  branding: text("branding"),
});

// migrations/0004_login.sql, 0009_mfa.sql
export const loginSessions = sqliteTable("login_sessions", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  clientRef: text("client_ref").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  scope: text("scope").notNull().default(""),
  state: text("state"),
  nonce: text("nonce"),
  codeChallenge: text("code_challenge"),
  codeChallengeMethod: text("code_challenge_method", { enum: ["S256"] }),
  loginHint: text("login_hint"),
  expiresAt: integer("expires_at").notNull(),
  createdAt: createdAt(),
  userId: text("user_id"),
  mfaStage: text("mfa_stage", { enum: ["challenge", "enroll", "recovery"] }),
  mfaFailures: integer("mfa_failures").notNull().default(0),
  passwordVerifiedAt: seconds("password_verified_at"),
  // migrations/0017_identity_providers.sql
  idpId: text("idp_id"),
  idpState: text("idp_state"),
  idpNonce: text("idp_nonce"),
  idpVerifier: text("idp_verifier"),
  // migrations/0024_passkeys.sql
  passkeyChallenge: text("passkey_challenge"),
  // migrations/0023_requested_claims.sql
  claims: text("claims", { mode: "json" }).$type<RequestedClaims>(),
});

// migrations/0019_email_codes.sql
export const emailCodes = sqliteTable("email_codes", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  email: text("email").notNull(),
  userId: text("user_id"),
  codeHash: text("code_hash").notNull(),
  expiresAt: integer("expires_at").notNull(),
  failures: integer("failures").notNull().default(0),
  sends: integer("sends").notNull().default(1),
  lastSentAt: integer("last_sent_at").notNull(),
  createdAt: createdAt(),
});

// migrations/0004_login.sql
export const authorizationCodes = sqliteTable("authorization_codes", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  clientRef: text("client_ref").notNull(),
  userId: text("user_id").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  scope: text("scope").notNull().default(""),
  nonce: text("nonce"),
  codeChallenge: text("code_challenge"),
  codeChallengeMethod: text("code_challenge_method", { enum: ["S256"] }),
  expiresAt: integer("expires_at").notNull(),
  usedAt: seconds("used_at"),
  createdAt: createdAt(),
  authTime: seconds("auth_time"),
  // migrations/0023_requested_claims.sql
  claims: text("claims", { mode: "json" }).$type<RequestedClaims>(),
  mfa: flag("mfa"),
});

// migrations/0005_tokens.sql
export const signingKeys = sqliteTable("signing_keys", {
  realmId: text("realm_id").notNull(),
  kid: text("kid").notNull(),
  algorithm: text("algorithm", { enum: ["RS256"] })
    .notNull()
    .default("RS256"),
  status: text("status", { enum: ["active", "retired"] })
    .notNull()
    .default("active"),
  publicJwk: text("public_jwk").notNull(),
  privateJwkEnc: text("private_jwk_enc").notNull(),
  privateJwkIv: text("private_jwk_iv").notNull(),
  createdAt: createdAt(),
  retiredAt: seconds("retired_at"),
  // migrations/0021_signing_key_rotation.sql
  activatesAt: seconds("activates_at"),
  removesAt: seconds("removes_at"),
});

// migrations/0005_tokens.sql
export const refreshTokens = sqliteTable("refresh_tokens", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  clientRef: text("client_ref").notNull(),
  userId: text("user_id").notNull(),
  familyId: text("family_id").notNull(),
  scope: text("scope").notNull().default(""),
  expiresAt: integer("expires_at").notNull(),
  usedAt: seconds("used_at"),
  revokedAt: seconds("revoked_at"),
  createdAt: createdAt(),
  // migrations/0023_requested_claims.sql
  claims: text("claims", { mode: "json" }).$type<RequestedClaims>(),
});

// migrations/0007_audit_events.sql
export const auditEvents = sqliteTable("audit_events", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  occurredAt: integer("occurred_at").notNull().default(now),
  category: text("category", { enum: ["authentication", "admin"] }).notNull(),
  type: text("type").notNull(),
  outcome: text("outcome", { enum: ["success", "failure"] }).notNull(),
  reason: text("reason"),
  actorId: text("actor_id"),
  actorEmail: text("actor_email"),
  clientId: text("client_id"),
  targetType: text("target_type"),
  targetId: text("target_id"),
  targetLabel: text("target_label"),
  ip: text("ip"),
  country: text("country"),
  userAgent: text("user_agent"),
  details: text("details").notNull().default("{}"),
});

// migrations/0007_service_access_and_invitations.sql
export const invitations = sqliteTable("invitations", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  userId: text("user_id").notNull(),
  clientRef: text("client_ref"),
  continueUrl: text("continue_url"),
  expiresAt: integer("expires_at").notNull(),
  usedAt: seconds("used_at"),
  createdAt: createdAt(),
});

// migrations/0022_setup_links.sql
export const setupLinks = sqliteTable("setup_links", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  expiresAt: integer("expires_at").notNull(),
  createdAt: createdAt(),
});

// migrations/0014_password_resets.sql
export const passwordResets = sqliteTable("password_resets", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  userId: text("user_id").notNull(),
  clientRef: text("client_ref"),
  continueUrl: text("continue_url"),
  expiresAt: integer("expires_at").notNull(),
  usedAt: seconds("used_at"),
  createdAt: createdAt(),
});

// migrations/0009_mfa.sql
export const mfaFactors = sqliteTable("mfa_factors", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  userId: text("user_id").notNull(),
  type: text("type", { enum: ["totp"] })
    .notNull()
    .default("totp"),
  secretCiphertext: text("secret_ciphertext").notNull(),
  secretIv: text("secret_iv").notNull(),
  confirmedAt: seconds("confirmed_at"),
  lastUsedStep: integer("last_used_step").notNull().default(0),
  createdAt: createdAt(),
});

export const mfaRecoveryCodes = sqliteTable("mfa_recovery_codes", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  userId: text("user_id").notNull(),
  codeHash: text("code_hash").notNull(),
  usedAt: seconds("used_at"),
  createdAt: createdAt(),
});

// migrations/0024_passkeys.sql
export const passkeys = sqliteTable("passkeys", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  userId: text("user_id").notNull(),
  credentialId: text("credential_id").notNull(),
  publicKey: text("public_key").notNull(),
  counter: integer("counter").notNull().default(0),
  transports: text("transports", { mode: "json" }).$type<string[]>().notNull().default([]),
  synced: flag("synced").notNull().default(false),
  lastUsedAt: seconds("last_used_at"),
  createdAt: createdAt(),
});

// migrations/0010_sso_sessions.sql
export const ssoSessions = sqliteTable("sso_sessions", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  userId: text("user_id").notNull(),
  authTime: integer("auth_time").notNull(),
  mfa: flag("mfa").notNull().default(false),
  lastSeenAt: integer("last_seen_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
  createdAt: createdAt(),
});

// migrations/0013_roles.sql
export const roles = sqliteTable("roles", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  createdAt: createdAt(),
  updatedAt: integer("updated_at").notNull().default(now),
});

export const userRoles = sqliteTable("user_roles", {
  realmId: text("realm_id").notNull(),
  userId: text("user_id").notNull(),
  roleId: text("role_id").notNull(),
  createdAt: createdAt(),
});

// migrations/0016_role_permissions.sql
export const rolePermissions = sqliteTable("role_permissions", {
  realmId: text("realm_id").notNull(),
  roleId: text("role_id").notNull(),
  permission: text("permission").notNull(),
  createdAt: createdAt(),
});

// migrations/0015_client_roles.sql
export const clientRoles = sqliteTable("client_roles", {
  realmId: text("realm_id").notNull(),
  clientRef: text("client_ref").notNull(),
  roleId: text("role_id").notNull(),
  createdAt: createdAt(),
});

export const applicationRoles = sqliteTable("application_roles", {
  realmId: text("realm_id").notNull(),
  roleId: text("role_id").notNull(),
  clientRef: text("client_ref").notNull(),
  createdAt: createdAt(),
});

// migrations/0017_identity_providers.sql
export const identityProviders = sqliteTable("identity_providers", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  alias: text("alias").notNull(),
  displayName: text("display_name").notNull(),
  issuer: text("issuer").notNull(),
  clientId: text("client_id").notNull(),
  clientSecretCiphertext: text("client_secret_ciphertext").notNull(),
  clientSecretIv: text("client_secret_iv").notNull(),
  scopes: text("scopes").notNull().default("openid email profile"),
  status: text("status", { enum: ["enabled", "disabled"] })
    .notNull()
    .default("enabled"),
  allowSignUp: flag("allow_sign_up").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: integer("updated_at").notNull().default(now),
});

export const federatedIdentities = sqliteTable("federated_identities", {
  realmId: text("realm_id").notNull(),
  providerId: text("provider_id").notNull(),
  subject: text("subject").notNull(),
  userId: text("user_id").notNull(),
  createdAt: createdAt(),
});

// migrations/0020_realm_domains.sql
export const realmDomains = sqliteTable("realm_domains", {
  id: text("id").primaryKey(),
  realmId: text("realm_id").notNull(),
  domain: text("domain").notNull().unique(),
  createdAt: createdAt(),
});
