# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
project will follow [Semantic Versioning](https://semver.org/) from its first tagged release.

## [Unreleased]

### Added

- Administrators can be required to use a second factor: turn on **Require multi-factor authentication** in the `master` realm's
  settings. Each enrolls at their next sign-in. Off by default.

## [0.2.0] - 2026-12-23

Every optional feature that the OpenID Foundation's Basic OP conformance tests warned about or skipped.

### Changed

- **Breaking:** ID tokens no longer carry `name`, `email` and `email_verified` just because the `profile` or `email` scope was
  granted. OpenID Connect gives them at UserInfo. An application that reads them from the ID token has to call UserInfo, or add
  `claims={"id_token":{"email":null,"email_verified":null}}` to its authorization request, **before** you update.
- User attributes with a standard OpenID Connect name, such as `given_name` or `phone_number`, are now given to applications that
  are granted the matching scope.

### Added

- The `claims` request parameter, the `address` and `phone` scopes, and the full set of `profile` claims.
- `acr` in ID tokens: whether the sign-in used a second factor.
- UserInfo accepts the access token in the form body of a `POST`.
- Unsigned request objects (the `request` parameter). Everything inside is checked as if it had been in the address. Signed ones
  are refused, and so is `request_uri`.

## [0.1.1] - 2026-12-22

Fixes from running the OpenID Foundation's conformance suite and from reviewing the audit log.

### Fixed

- An authorization code that is used twice now ends the sign-in it started, so its tokens stop working wherever sign-out is
  checked. Before, the second use was refused but the tokens from the first kept working. This needs the client to
  use refresh tokens; without them an access token belongs to no sign-in and lasts until it expires.
- The authorization endpoint accepts `POST`, as OpenID Connect requires.
- The `request` and `request_uri` parameters are refused with `request_not_supported` and `request_uri_not_supported`. Before,
  they were ignored. Discovery says that neither is supported.
- The audit log now records six admin changes it missed: a service account's roles and access, a role's permissions, adding and
  removing an email domain, and ending someone's session. A test fails if a new admin route is not recorded.
- A change to a realm's settings appears in that realm's own audit log, not only in the master realm's.
- Audit events name the user, client or role they are about in every case, and call service accounts service accounts.
- **Save changes** in realm settings sits directly under the settings it saves.

### Added

- A [threat model](docs/threat-model.md): what Authflared defends against, how, and where it does not.

### Changed

- A realm's signing key is decrypted and imported once per Worker isolate, not for every token.

## [0.1.0] - 2026-12-22

First public preview. Authflared is pre-release and has not had an independent security review.

### Security

- The account lockout holds when many sign-ins arrive at once. Each attempt is now charged before the password is checked;
  before, parallel requests could each be checked before the failure count moved.
- A refresh token replayed, or a person signed out, while a refresh is in progress now always ends the sign-in. Before, the
  replacement token could be stored just after the sign-in was revoked and keep working.
- Wrong emailed sign-in codes count towards the account lockout, so starting new sign-ins gives no extra guesses.
- Password sign-in is rate limited per client IP (`LOGIN_LIMITER` in `wrangler.jsonc`, 30 a minute).
- The admin console is served with a strict Content-Security-Policy and can no longer be framed by another site.
- The API reference at `/api/docs` runs its CDN script only if the content matches a pinned hash, under a
  Content-Security-Policy.
- Disabling a person revokes their refresh tokens, so enabling them again does not revive old sign-ins.
- A service account can no longer be mistaken for a person: a client ID that looks like a user ID (a UUID) is refused, an
  existing client with one gets no `client_credentials` token, and service tokens carry `"subject_type": "service"`.
- A public client's refresh tokens always rotate, even in a realm with `refreshTokenRotation` off.
- Answers from identity providers are cut off at the size limit while reading, and the time limit covers the whole answer.

### Removed

- Realm settings that were accepted but did nothing: `allowedEmailDomains`, `allowRegistration`, `emailProvider`, `emailFrom`,
  `emailSettings` and `settings`, and the `passkey` and `social` sign-in methods. Sending one is now a 422.
- Console screens and controls that did nothing: the Webhooks and API keys pages, and the self-service registration and email
  provider settings. The Worker never used them. Email is set up with `MAIL_FROM` (see the README's Password reset section).

### Added

- Updates: versioned releases, `npm run update` to bring a copy up to the newest one while keeping its settings, and a notice in
  the console when there is a newer release, which stays until installed if it fixes a security problem. `GET /api/version`.
- First-run setup in the browser: while there is no administrator, `npm run deploy` (and the Deploy to Cloudflare button) prints
  a one-time link for creating one, and the console says where to find it instead of "Unknown application". Migration
  `0022_setup_links.sql`.
- `npm run deploy`, and so the Deploy to Cloudflare button, applies database migrations before deploying. Scripts and docs name
  the database by its binding (`DB`), so they work whatever the database is called.
- Signing key rotation: rotate without downtime, replace a leaked key at once, or rotate automatically every
  `signingKeyRotationDays`. In the console under Settings, and at `/api/realms/{realm}/signing-keys`. Migration
  `0021_signing_key_rotation.sql`: apply it before deploying this version.
- Service accounts page in the console, and `GET /api/realms/{realm}/service-accounts`: the machines of a realm with their
  scopes and roles. The Clients page now lists applications only, and the client list and counts take `kind`.
- Discovery lists the `client_credentials` grant.
- `POST /realms/{realm}/permissions/resolve` also takes `{ "user": "<sub>" }`: that active person's current roles and their
  permissions (404 for anyone unknown, not active, or of another realm).
- The console shows Service access for any confidential client with the `client_credentials` grant, including applications
  people sign in to, not only pure service clients.
- OAuth 2.0 and OpenID Connect provider on Cloudflare Workers with D1: authorization code with PKCE, refresh tokens with
  rotation and reuse detection, client credentials, discovery, JWKS and revocation.
- Realms (tenants) with their own users, clients, signing keys, branding and sign-in policy.
- Single sign-on: a per-realm session cookie lets applications skip the sign-in page (`prompt=none`, `prompt=login`, `max_age`, `auth_time`), and an OpenID Connect logout endpoint ends it.
- OpenID Connect UserInfo (`/oauth/userinfo`) and OAuth 2.0 token introspection (`/oauth/introspect`), both of which see revocation immediately.
- Roles: create roles, give them to people, and require them per OAuth client, enforced at sign-in, single sign-on, code exchange, refresh and userinfo. Migration `0013_roles.sql`.
- TOTP multi-factor authentication with recovery codes, account lockout, invitations and per-client sign-in page design.
- Password reset: "Forgot your password?" on the sign-in page emails a single-use, one-hour link through Cloudflare Email Service (the `EMAIL` binding; sender set by `MAIL_FROM` in `wrangler.jsonc`), rate limited per IP and answering the same for every address. A service client holding `users:reset_password` can also request a link for its own email. Setting the password ends the person's other sign-ins. Migration `0014_password_resets.sql`.
- Identity providers: sign in with Google, Microsoft Entra ID or any OpenID Connect provider (authorization code with PKCE, full ID token checks, linking by verified email, optional sign-up). Provider buttons appear on the sign-in page. Migration `0017_identity_providers.sql`.
- Sign-in page design: a realm default (centered, or a vertical split with a photo, headline and tagline on either side; light, dark or automatic) with a configurator and live preview under Realm branding, and the same designer on each client as an override. Invitation and password pages now follow the realm design. Migration `0018_realm_branding.sql`.
- Sign in with an email code: add `email_otp` to a realm's `loginMethods` and the sign-in page offers **Email me a sign-in code**. A 6-digit code is emailed (same Cloudflare Email Service as password reset), lives 10 minutes, works once, dies after 5 wrong guesses, and can be re-sent after a minute up to 4 times per sign-in. Only a keyed hash is stored, every address gets the same page whether or not it has an account, and a person with an authenticator (or in a realm that requires MFA) still goes through the second step. Migration `0019_email_codes.sql`.
- Sign-in page photos can be uploaded (PNG, JPEG or WebP, up to 5 MB) instead of only linked. They are stored in R2 (`BRANDING_IMAGES`, bucket `authflared-branding`) and served from the Worker.
- Audit log with 90-day retention.
- Daily audit archive: a Cron Trigger writes each finished day of every realm to R2 (`AUDIT_ARCHIVE`) as gzipped NDJSON with a hash-chained manifest. Events leave D1 only after they are archived and past retention. See the README's Audit log section for setup.
- Admin API described by an OpenAPI 3.1 document, with an interactive reference at `/api/docs`.
- Admin console (React) served from the same Worker.
