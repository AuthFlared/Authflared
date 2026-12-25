<div align="center">
  <h1>
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.png" />
      <img src="docs/images/logo-light.png" alt="Authflared" width="280" />
    </picture>
  </h1>

  **A lightweight, serverless Identity Provider built on Cloudflare Workers.**

  [Website](https://authflared.github.io)

  OAuth 2.0 · OpenID Connect (OIDC) · Single Sign-On (SSO)

  <img src="docs/images/demo.gif" alt="Demo: signing in to the admin console, registering an app, requiring MFA, and reading the audit log" width="820" />
</div>

---

## Overview

Authflared is an Identity Provider (IdP) that runs on Cloudflare Workers. It provides centralized authentication, Single Sign-On (SSO), and identity management through OAuth 2.0 and OpenID Connect (OIDC).

Because it runs on serverless edge infrastructure, Authflared delivers scalable, secure, globally distributed authentication with minimal operational overhead.

## Deploy your own

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Authflared/Authflared)

The button copies this repository into your GitHub account and deploys it to your Cloudflare account: it creates the D1 database and the two R2 buckets declared in `wrangler.jsonc`, builds the admin console, creates the database tables, and deploys the Worker. R2 has to be enabled on the Cloudflare account first (**R2** in the dashboard). Cloudflare will ask for the one secret in `.dev.vars.example`, `SIGNING_KEY_SECRET` (at least 32 characters of randomness; it encrypts every realm's private signing key, so keep it and do not change it later).

After the first deploy, once:

1. **Open the setup link.** It is printed at the end of the deployment log: in the Cloudflare dashboard, open your Worker, then its latest build. Choose your email and password there; that account is the first administrator.
2. **Sign in** at `https://<your-worker-address>/admin`.

The link works once, for 24 hours. Every deployment prints a new one until an administrator exists.

Put the Worker on the custom domain you will use **before** you register any client: tokens carry the address they were issued from as their issuer, and applications validate against it.

Deploying by hand instead:

```sh
npm install
npx wrangler d1 create authflared                    # paste the id it prints into d1_databases in wrangler.jsonc
npx wrangler r2 bucket create authflared-audit-archive
npx wrangler r2 bucket create authflared-branding
npm run deploy
npx wrangler secret put SIGNING_KEY_SECRET           # at least 32 characters of randomness
```

Then follow the two steps above. `npm run deploy` applies new database migrations before it deploys, here and on every upgrade.

Authflared is a **preview**: pre-release, and without an independent security review. Read [SECURITY.md](SECURITY.md) before protecting anything important with it.

### Updating

Your copy does not change by itself. The admin console tells you when there is a newer release, and keeps telling you if one fixes a security problem. To hear about it by email too, choose **Watch**, **Custom**, **Releases** and **Security alerts** on this repository.

In a checkout of your copy:

```sh
npm run update     # applies the newest release as one commit, and keeps your settings
npm install
git push           # Cloudflare builds and deploys it, including database migrations
```

If you do not deploy from Git, run `npm run deploy` instead of `git push`. Where the release and your own changes touch the same lines, the command stops, lists the files and leaves the choice to you. `npm run update -- 0.2.0` picks a particular release.

A copy made before 0.1.0 has no `npm run update` yet. Bring it to 0.1.0 once by hand. This replaces every file of Authflared except your settings, including any you changed:

```sh
git fetch https://github.com/Authflared/Authflared.git v0.1.0
git checkout FETCH_HEAD -- . ':!wrangler.jsonc' ':!.github'
npm install
git commit -am "Update Authflared to 0.1.0" && git push
```

The console finds out by reading one public file from this repository's newest release. The request says nothing about your deployment. To turn it off, add `"UPDATE_CHECK": "off"` to `vars` in `wrangler.jsonc`.

### Roadmap

- **Main secret rotation:** change `SIGNING_KEY_SECRET` after the first deploy. Until then, keep the one you set.
- **Scopes and audiences for your own APIs**, such as `orders:read`. Until then, services can check roles and permissions.
- **Administrator roles.** Until then, every user of the `master` realm is a full administrator.
- **Passkeys** and **SAML**.
- **An independent security review.**

## Develop

```sh
npm install        # also installs the git hooks
npm run types      # generate the Worker's types (once per checkout)
npm run dev        # Worker on :8787 and the admin console with hot reload on :5173
npm test           # worker and console tests
```

The local console opens at `http://localhost:5173`: sign in as `admin@example.com` with the password `AuthFlared-dev-1` (development seed data only).

Requires Node 24 (`.nvmrc`). See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request, and
[worker/README.md](worker/README.md) and [web/README.md](web/README.md) for how each half is laid out.

## API

The Worker publishes its contract as OpenAPI 3.1 and renders it as interactive docs:

| Path | What |
| --- | --- |
| `/api/openapi.json` | The OpenAPI document, generated from the route schemas (Zod) |
| `/api/docs` | Interactive API reference, rendered from that document |

Routes are defined with `@hono/zod-openapi`, so the request and response schemas in the code are the source of truth. The admin UI never hand-writes API types: it uses a typed client generated from the spec.

After you add or change a route, regenerate the spec and the client types, and commit the results:

```sh
npm run api         # api/openapi.json  ->  web/src/api/schema.d.ts
npm run api:check   # CI: regenerate and fail if the committed files are stale
```

A Worker test also fails if `api/openapi.json` no longer matches what the Worker serves.

### Realms

A realm is a tenant with its own users, clients, keys and settings, stored in Cloudflare D1 (`migrations/`). Create, read, update, and delete them over the API:

| Method and path | What |
| --- | --- |
| `GET /api/realms` | List realms |
| `POST /api/realms` | Create a realm (`name` and `displayName` are required) |
| `GET /api/realms/{name}` | Get one realm |
| `PATCH /api/realms/{name}` | Update settings. The `name` is immutable |
| `DELETE /api/realms/{name}` | Delete a realm |

Errors share one shape, `{ "error": { "code", "message", "issues?" } }`, with `404` (not found), `409` (name taken), and `422` (invalid request).

### Users

Every user belongs to exactly one realm and is managed under that realm's URL:

| Method and path | What |
| --- | --- |
| `GET /api/realms/{realm}/users` | List users. Query: `search` (email or name), `status`, `limit`, `offset` |
| `GET /api/realms/{realm}/users/summary` | Counts by status, and how many have MFA |
| `POST /api/realms/{realm}/users` | Create (invite) a user. Emails are unique per realm, not globally |
| `GET`, `PATCH`, `DELETE /api/realms/{realm}/users/{id}` | Read, update, remove |
| `POST /api/realms/{realm}/users/{id}/reset-mfa` | Make the user enroll again |

### Clients

OAuth 2.0 and OpenID Connect applications. Like users, every client belongs to exactly one realm.

| Method and path | What |
| --- | --- |
| `GET /api/realms/{realm}/clients` | List clients. Query: `search`, `status`, `protocol`, `limit`, `offset` |
| `GET /api/realms/{realm}/clients/summary` | Counts |
| `POST /api/realms/{realm}/clients` | Register a client. Returns the secret once |
| `GET`, `PATCH`, `DELETE /api/realms/{realm}/clients/{id}` | Read, update, delete |
| `POST /api/realms/{realm}/clients/{id}/rotate-secret` | Issue a new secret and invalidate the old one |

- A **confidential** client gets a secret (`afs_…`). It is returned only when it is created or rotated; the database stores just its SHA-256 hash and the last four characters. A **public** client has no secret and must use PKCE.
- The `client_id`, protocol, and type are fixed when the client is created. The `client_id` is unique within a realm, so two realms can each have a `web-app`.
- Redirect URIs must be `https://`, `http://` for `localhost`, or, for a public client, a [mobile app link](#mobile-apps-app-links) such as `com.example.app:/callback` (one slash, not `://`). They must match exactly, with no wildcards or fragments. The authorization code grant needs at least one, refresh tokens need the authorization code grant, and public clients cannot use client credentials. Violations return `422` with the field in `issues`.

### Discovery

Each realm publishes its own OpenID Connect discovery document:

```
GET /realms/{realm}/.well-known/openid-configuration
```

The issuer is this server's origin plus `/realms/{realm}`, and every endpoint hangs off `/realms/{realm}/oauth/`. An unknown realm is a JSON `404`, and so is a disabled one. The document advertises the full endpoint set, and every endpoint in it is built (below).

### Signing users in

An application sends people to a realm's hosted sign-in page. This is the browser half of the OAuth 2.0 authorization code flow.

```
GET /realms/{realm}/oauth/authorize
  ?response_type=code
  &client_id=acme-dashboard-web
  &redirect_uri=https://dashboard.acme.co/callback
  &scope=openid profile
  &state=<random value you check on return>
  &code_challenge=<BASE64URL(SHA256(code_verifier))>
  &code_challenge_method=S256
```

| Parameter | Notes |
| --- | --- |
| `response_type` | Must be `code` |
| `client_id` | The client's public ID, in this realm |
| `redirect_uri` | Required. Must **exactly** equal one of the client's registered redirect URIs |
| `scope` | OpenID Connect clients must include `openid` |
| `code_challenge`, `code_challenge_method` | PKCE. Only `S256` is accepted. Required for public clients and any client with "Require PKCE" |
| `state`, `nonce` | Optional. Returned and stored unchanged |
| `login_hint` | Optional. Pre-fills the email field |

After the person signs in, the browser is redirected to `redirect_uri` with `code`, `state`, and `iss` (the realm's issuer). The code is single-use and valid for 60 seconds.

How problems are reported:

- If the client or `redirect_uri` can't be trusted (unknown client, disabled client, URI not registered), the person sees an error page. The browser is **never** redirected, so a forged link cannot bounce someone to an attacker's address.
- Once the redirect URI has been verified, problems with the request itself (`unsupported_response_type`, `invalid_scope`, `invalid_request`) are sent back to it as OAuth errors, with `state` and `iss`.

Security properties:

- The sign-in form is bound to the request by a random token held in an `HttpOnly`, `SameSite=Lax` cookie (and echoed in a hidden field). A page on another site cannot forge a matching pair. Requests whose `Origin` is another site are refused.
- Only the SHA-256 of that token, and of the authorization code, is stored.
- Every failed sign-in says "Invalid email or password", takes the same time, and behaves the same for unknown, disabled, invited, and password-less accounts. Five failures lock the account for 15 minutes; setting a new password lifts the lock. Every attempt is charged before the password is checked, so sending many at once gives no extra guesses.
- Password sign-in is also rate limited per client IP (30 a minute, the `LOGIN_LIMITER` binding in `wrangler.jsonc`; over the limit answers `429` before any account is looked up). Raise it if many people share one address.
- Pages use a strict Content-Security-Policy (no scripts, one nonce'd stylesheet), `X-Frame-Options: DENY`, and `no-store`. They make no third-party requests.
- A realm that requires MFA refuses every sign-in until a second factor exists, rather than skipping the requirement.
- Passwords are PBKDF2-HMAC-SHA256 with a per-user salt. Cloudflare Workers caps PBKDF2 at 100,000 iterations, which is below current OWASP guidance, so the lockout matters. Hashing takes CPU time, so use a Workers plan whose CPU limit allows it.

### Tokens

An application exchanges the code for tokens at the realm's token endpoint, and checks them with the realm's public keys.

```
POST /realms/{realm}/oauth/token        Content-Type: application/x-www-form-urlencoded
GET  /realms/{realm}/oauth/jwks
```

| Grant | Parameters |
| --- | --- |
| `authorization_code` | `code`, `redirect_uri` (exactly as in the authorization request), `code_verifier` (PKCE) |
| `refresh_token` | `refresh_token`, and optionally a narrower `scope` |

- **Client authentication:** `client_secret_basic` (an `Authorization: Basic` header), `client_secret_post`, or none for public clients, which rely on PKCE. Use one method per request. A confidential client without a valid secret, an unknown client and a disabled client all get the same `401 invalid_client`.
- **Responses** are `{ access_token, token_type, expires_in, scope, refresh_token?, id_token? }` and errors are `{ error, error_description }` as in RFC 6749. Nothing is cacheable, and the endpoint answers CORS preflights so browser apps can use it.
- **Access tokens** are RS256 JWTs (`typ: at+jwt`) with `iss`, `sub` (the user's id), `aud` and `client_id` (the client's public ID), `scope`, `iat`, `exp`, `jti`. **ID tokens** are issued when the scope includes `openid`, carry the request's `nonce`, and say how the person signed in with `acr` (`urn:authflared:acr:1fa`, or `urn:authflared:acr:mfa` with a second factor). Name, email and the rest are read from [UserInfo](#reading-the-signed-in-person); an application that needs one in the ID token asks for it with the `claims` parameter. Lifetimes come from the realm's `accessTokenTtl`.
- **The code** works once. Any failed attempt to redeem it (wrong verifier, wrong redirect URI, wrong client) also uses it up. Presenting a used code again ends the sign-in it started, because one of the two copies may be stolen.
- **Refresh tokens** are issued to every client that has the `refresh_token` grant, whatever the scope, and last `refreshTokenTtl`. With `refreshTokenRotation` on, each use returns a new token and the old one stops working; presenting a used token again revokes the whole chain it came from. A public client's tokens always rotate, whatever the setting. With rotation off, a confidential client's token stays valid and is not reissued. A refresh can ask for less than the original scope, never more, and fails if the user was disabled.
- **Signing keys** are one RSA-2048 pair per realm, created the first time the realm needs one (generation takes a moment) and published by `/oauth/jwks` with only public members. The private half is stored encrypted with AES-GCM under `SIGNING_KEY_SECRET`, bound to its realm and key id. `npm run dev` creates a local `.dev.vars` containing one. In production set your own with `npx wrangler secret put SIGNING_KEY_SECRET` (at least 32 characters of randomness) before the first token is issued, and keep it: changing it makes stored keys unreadable. Without it the endpoints answer `500 server_error` and no key is created.

### Single sign-on

Signing in at the hosted page starts a **single sign-on session** for that realm in that browser. The next application that
sends the person to `/oauth/authorize` gets an authorization code straight away, with no sign-in page, until the session ends.

- **The cookie** is `af_sso`: `HttpOnly`, `SameSite=Lax`, `Secure` over https, and limited to `/realms/{realm}`, so one realm's
  session is never presented to another. The database stores only its SHA-256.
- **Lifetime** comes from the realm settings you already have: the session ends after `sessionIdleTimeout` without use (every
  skipped sign-in counts as use) and after `sessionMaxLifetime` regardless.
- **A fresh sign-in is required** when the application sends `prompt=login`, or `max_age` and the session is older than that.
  `prompt=none` never shows a page: it answers with a code if there is a usable session and `login_required` if not. The ID
  token carries `auth_time`, the moment the person actually signed in (not when the session was reused).
- **It is not reused** if the user is no longer active or is locked, if `login_hint` names someone else, or if a second factor
  is now required that the session never went through (the realm began to require one, or the user enrolled one). Disabling a
  user, resetting their second factor, or setting their password ends their sessions. Disabling a user or setting their
  password also revokes their refresh tokens.
- **Every interactive sign-in replaces the session**, so a session id planted before sign-in can never become the signed-in one.
- **The audit log** records a skipped sign-in as a `login` success with the reason `sso`.

### Logging out

```
POST /realms/{realm}/oauth/revoke       Content-Type: application/x-www-form-urlencoded
```

`token` is the refresh token; authenticate the client as for the token endpoint (a public client sends just `client_id`). This is RFC 7009 token revocation: it ends one application's tokens. The refresh token and every token from the same sign-in stop working. To sign a person out of the single sign-on session as well, use the logout endpoint below. The answer is always an empty `200` for an authenticated client, whether or not the token was found, so it cannot be used to probe for tokens; a token issued to another client is left alone. Wrong or missing client credentials get `401 invalid_client`. The endpoint answers CORS preflights.

Access tokens are self-contained and cannot be recalled, so they keep verifying until they expire (`accessTokenTtl`). To make a logout take effect at once, a resource server can check the `sid` claim, the id of the sign-in the token belongs to; the admin API does, so the console's "Sign out" locks that session out immediately. Tokens from clients without the `refresh_token` grant have no `sid`.

#### Signing out of everything

```
GET|POST /realms/{realm}/oauth/logout
```

This is OpenID Connect RP-Initiated Logout, advertised as `end_session_endpoint`. It ends the browser's single sign-on session,
clears the cookie, and revokes every refresh token the person holds in the realm, so access tokens that carry `sid` stop being
accepted.

- With a valid `id_token_hint` (an ID token this realm issued; expiry is not checked) a `GET` signs out immediately. With no
  proof of who is asking it shows a confirmation page that `POST`s, so a link on another site cannot sign people out. A `POST`
  must come from the same origin.
- `post_logout_redirect_uri` (plus `state`) is honoured only with a valid hint, and only if it exactly matches one of that
  client's registered **redirect URIs**. Authflared has no separate post-logout list. Otherwise the person sees a "Signed out" page.

### Reading the signed-in person

```
GET|POST /realms/{realm}/oauth/userinfo       Authorization: Bearer <access token>
```

OpenID Connect UserInfo. A `POST` may carry the token as `access_token` in a form body instead of the header. The access token must
have the `openid` scope; the answer holds `sub`, plus what the other scopes release:

| Scope | Claims |
| --- | --- |
| `profile` | `name`, `updated_at`, and `given_name`, `family_name`, `middle_name`, `nickname`, `preferred_username`, `profile`, `picture`, `website`, `gender`, `birthdate`, `zoneinfo`, `locale` |
| `email` | `email`, `email_verified` |
| `phone` | `phone_number`, `phone_number_verified` |
| `address` | `address` |

Name and email are fields of the user. The rest come from the user's `attributes`, under the same names, and are left out when they
are not set. To ask for single claims, or to get one in the ID token, send the standard `claims` parameter with the authorization
request, for example `claims={"id_token":{"email":null}}`.

Like the admin API, it stops accepting a token as soon as its sign-in is logged out, the
user is disabled, or the client is disabled. A missing or bad token is `401` with a `WWW-Authenticate` challenge (RFC 6750); a
token without `openid` is `403 insufficient_scope`. Tokens issued to a service client have no person and are refused. The endpoint answers CORS preflights.

### Checking a token

```
POST /realms/{realm}/oauth/introspect         Content-Type: application/x-www-form-urlencoded
```

OAuth 2.0 token introspection (RFC 7662). A backend sends `token` and authenticates as a **confidential** client (Basic or
`client_secret_post`). The answer is `{"active": true, "scope", "client_id", "username", "sub", "exp", …}` for a live token and
exactly `{"active": false}` for everything else, so it never reveals why. Unlike checking the signature yourself, it sees
revocation: a logged-out sign-in, a rotated or revoked refresh token, a disabled user and a service client whose scope was
withdrawn are all inactive at once.

- Both **access tokens** (including a service client's) and **refresh tokens** can be introspected.
- A client is told only about tokens **issued to itself**. Another client's token is `{"active": false}`. (A resource server
  that is not the client the token was issued to cannot introspect it yet.)
- Public clients are refused (`401 invalid_client`), because the answer includes the person's email.
- The audit log records a refused caller (`introspect`, failure), never the token.

### Signing key rotation

Each realm signs with its own key. Rotate it in the console (Settings, **Signing keys**) or over the API:

| Method and path | What |
| --- | --- |
| `GET /api/realms/{realm}/signing-keys` | The published keys: `waiting`, `signing` or `retiring` |
| `POST /api/realms/{realm}/signing-keys/rotate` | Routine change, with no downtime |
| `POST /api/realms/{realm}/signing-keys/replace` | Emergency change for a leaked key |

- **Rotate** publishes a new key at once, signs with it after 10 minutes (twice the JWKS cache time), and removes the old key 25
  hours later, when nothing it signed can still be valid. A second rotation in those 10 minutes is a `409`.
- **Replace** deletes every key of the realm and signs with a new one immediately. Access and ID tokens already issued stop
  working; refresh tokens keep working. Applications that cache the key list may accept old tokens for up to 5 more minutes.
- **Automatic:** set `signingKeyRotationDays` (7 to 365) on the realm. The daily Cron Trigger starts the rotation. It is off by
  default, because an application with a key copied into its settings stops working when the key changes.
- Applications must read keys from `jwks_uri` and choose by `kid`, refetching when they meet an unknown one. Standard libraries do.
- Only administrators can do this, never a machine caller, and each change is in the audit log.

If `SIGNING_KEY_SECRET` itself leaked, replacing the keys is not enough: it also encrypts authenticator secrets and identity
provider secrets, and there is no supported way to change it yet.

## Sign in with an email code

Add `"email_otp"` to a realm's `loginMethods` (`PATCH /api/realms/{realm}` with `{"loginMethods":["password","email_otp"]}`) and the sign-in page gets an
**Email me a sign-in code** button next to **Sign in**. It needs email sending (`MAIL_FROM` and the `EMAIL` binding, as for password reset) and the
`SIGNING_KEY_SECRET`; without either the button is hidden and the two endpoints answer 404. Passwords keep working.

The person types their email address and presses the button. If the address belongs to an active, unlocked user, a 6-digit code is emailed.
Either way the next page says "If this address can sign in here, we sent a code", so the page cannot be used to find out who has an account.
Entering the code continues exactly as after a correct password: a person with an authenticator, or any person in a realm with `requireMfa`, still gets the second step.

- The code is random, lives 10 minutes, works once, and is replaced by a resend. Only an HMAC of it (under the Worker secret, bound to the realm and the sign-in attempt) is stored in `email_codes`.
- 5 wrong guesses kill the code (guesses are charged before the code is compared, so parallel guesses share the 5). A resend needs a minute since the last send; one sign-in attempt can send at most 4 codes.
- Wrong codes also count towards the account lockout, together with wrong passwords and wrong authenticator codes: 5 failures, then 15 minutes. Starting another sign-in gives no extra guesses.
- Per client IP and per address, the `FORGOT_PASSWORD_LIMITER` binding applies before anything is looked up (over the limit answers `429`). Without the binding there is no such limit.
- The audit log records `email_code.send` and `login` events (with `details.method = "email_code"`), never the code.
- A successful sign-in this way does not mark the address as verified.

## Password reset

People who forget their password use **Forgot your password?** on the sign-in page. They enter their email address, Authflared
emails a link, and the link opens a hosted page where they choose a new one.

**Set up email.** Authflared sends mail through [Cloudflare Email Service](https://developers.cloudflare.com/email-service/) using the
`EMAIL` `send_email` binding in `wrangler.jsonc`. Onboard a sending domain to Email Service in the Cloudflare dashboard, then set the sender
address in `wrangler.jsonc` (`vars.MAIL_FROM`, for example `noreply@mail.example.com`), which must be on that domain. While it is empty, email features are off. For local development add
`MAIL_FROM=...` to `.dev.vars`.

If `MAIL_FROM` is removed, the **Forgot your password?** link is hidden and `/realms/{realm}/forgot-password` says reset by email is not set up.
The sender's display name is the realm's display name.

How it behaves:

- The form answers the same page for every address, whether or not it belongs to anyone, and the mail is sent after the response, so neither the content nor the timing reveals who has an account.
- A link is created only for an **active** person. Invited people have an invitation instead, and disabled people get nothing.
- Rate limited per client IP (5 requests a minute, the `FORGOT_PASSWORD_LIMITER` binding in `wrangler.jsonc`; over the limit answers `429` before any account is looked up), and the same person is not mailed twice within two minutes.
- Links work once, expire after one hour, and only their SHA-256 is stored. Asking again replaces the earlier link. A link stops working if the person is disabled after it was issued.
- Setting the new password lifts any lockout, ends the person's single sign-on sessions and revokes their refresh tokens. It does not remove multi-factor enrollment, so a second factor is still required at the next sign-in.
- Requests and completions are written to the audit log as `password_reset.request` and `password_reset.complete` (a failed or skipped request has a `reason` such as `unknown_user`, `too_soon` or `mail_failed`).

**From your own application instead.** A service client (`client_credentials` grant) holding the `users:reset_password` scope can
ask for a link and send it itself, for example inside its own branded email:

```sh
curl -X POST https://idp.example/realms/acme/password-resets \
  -H "authorization: Bearer $SERVICE_TOKEN" -H "content-type: application/json" \
  -d '{"email": "mia@acme.co", "continueUrl": "https://app.acme.co/signin"}'
# {"userId": "...", "status": "active", "resetUrl": "https://idp.example/realms/acme/password-reset/<token>", "expiresAt": "..."}
```

`resetUrl` is `null` for an unknown, invited, or disabled address (and `status` says why). `continueUrl` is optional and must belong to an application registered in the realm. This endpoint does not need email to be set up.

## Roles: who may use which application

By default every active person in a realm can sign in to every OAuth client. Roles narrow that. A role is a
named label in one realm (for example `hr`); you give it to people, and a client can require one or more roles.

```sh
# Create the role and give it to Hana.
curl -X POST  $BASE/api/realms/acme/roles -d '{"name":"hr"}'
curl -X PUT   $BASE/api/realms/acme/users/$HANA/roles/$ROLE
# The client is for HR only.
curl -X PUT   $BASE/api/realms/acme/clients/$CLIENT/roles -d '{"roleIds":["'$ROLE'"]}'
```

- An application with no required roles is open to everyone in the realm. With roles, a person needs **at least one** of them.
- The rule is checked every time, not only at the sign-in page: after the password and second factor, when an existing
  single sign-on session would skip the page, when a code or refresh token is exchanged, and at userinfo. Someone
  already signed in elsewhere is refused too, and gets no session from a refused attempt.
- Taking a role away stops new sign-ins, tokens and refreshes. An access token already issued stays valid until it expires.
- A role cannot be deleted while an application requires it (409 `role_in_use`), because that would quietly open the
  application to everyone. Change the application's roles first. Role names cannot be renamed, for the same reason.
- Not built yet: SAML service providers and groups of roles.

### The `roles` claim

Every access token carries a `roles` claim: the names of the roles the caller holds, so a receiving service can look up
what they grant. It is read when the token is issued, so a role taken away
disappears at the next token or refresh. A token already issued keeps its claim until it expires.

- A person's token carries the roles that person holds (an empty list if none).
- A service client has no person behind it, so it holds roles itself. These are separate from the roles a person needs to
  use the client. Its `client_credentials` token carries them, and it carries `[]` until some are set.
- A service token is never a person's: its `sub` is the client ID, it carries `"subject_type": "service"` (a claim of
  Authflared's own, absent from a person's token), and a client ID that looks like a user ID (a UUID) is refused.

The console lists these machines under **Service accounts**, with their scopes, roles and when the secret last changed
(`GET /api/realms/{realm}/service-accounts`). They are ordinary clients, so there is no hidden user behind one.

```sh
curl -X PUT $BASE/api/realms/acme/clients/$SERVICE_CLIENT/service-roles -d '{"roleIds":["'$ROLE'"]}'
```

Deleting a role removes it from every service client that held it, which only ever reduces what a machine may do.

### Permissions: what a role may do

A role can grant permissions: plain strings a service defines and checks, such as
`com.example.inspections.read-inspections:all` (lowercase letters, numbers and `. _ : * / -`, up to 128
characters, at most 200 per role). Authflared stores them and never interprets them. A trailing `.*` or `:*` is a prefix
wildcard (`com.example.inspections.*`), and `*` alone grants everything; the service that checks a permission applies these rules.

```sh
curl -X PUT $BASE/api/realms/acme/roles/$ROLE/permissions -d '{"permissions":["com.example.inspections.read-inspections:all"]}'
```

**Tokens carry role names only, never permissions.** A service that needs to know what a caller may do looks it up, every
time (it may cache briefly), so a change takes effect without waiting for tokens to be reissued. The lookup is a service
endpoint, guarded like invitations: the service's own client holds the `permissions:read` scope and sends

```sh
curl -X POST $BASE/realms/acme/permissions/resolve -H "Authorization: Bearer $SERVICE_TOKEN" -d '{"roles":["hr","ops"]}'
# {"roles":["hr","ops"],"permissions":["..."]}   the union; a name that is not a role of this realm adds nothing
```

Or ask about one person: Authflared reads their roles now, so a role taken away applies at once, not at their next sign-in.

```sh
curl -X POST $BASE/realms/acme/permissions/resolve -H "Authorization: Bearer $SERVICE_TOKEN" -d '{"user":"<sub>"}'
# {"user":"<sub>","roles":["hr"],"permissions":["..."]}   404 unless they are an active user of this realm
```

A service token is only accepted by the realm that issued it, so a realm can only ever resolve its own roles and people.

The calling client can be a pure service client or an application people sign in to: any **confidential** client with the
`client_credentials` grant has service access (scopes and its own roles), set in the console with the Service access action
on its row (under Service accounts or Clients), like a Keycloak client with service accounts on. A web app therefore needs no second client to look up permissions.

## Machine access to the admin API (CI)

A deploy can give each worker its own service client without a person signing in. This is ordinary OAuth: a client in the
**master** realm uses the `client_credentials` grant, and the admin API accepts its token. It is deliberately narrow:

- The scope is `admin:service-clients`. A human administrator must allow it for the client
  (`PUT /api/realms/master/clients/{id}/service-scopes {"scopes":["admin:service-clients"]}`); nobody can grant it by a request alone.
  In the master realm this is the only scope a client can have, and in every other realm it does not exist.
- It re-checks the client on every call (enabled, confidential, still holds the scope), like the other service endpoints.
- It reaches only these calls, in realms **other than master**: list/get clients, create a client, rotate a secret, and get/set
  service scopes. Everything else (users, roles, realms, events, `/api/me`, editing or deleting clients, the master realm itself) is 403.
- It can only create **service clients** (confidential, `client_credentials` as the only grant, no redirect URIs), and can only touch
  service clients that hold nothing an administrator added: no scope besides `permissions:read`, and no roles. So it can never act
  as the inviter, never change an app people sign in to, and never rotate its way into someone else's identity.
- The only scope it can grant is `permissions:read`, never `users:invite`, `users:reset_password` or an admin scope.
- Every call is in the audit log as `client:<client id>`.

```sh
# a person (once): create the CI client in master and allow it the admin scope
curl -X POST $BASE/api/realms/master/clients -d '{"clientId":"ci-provisioner","name":"CI","grantTypes":["client_credentials"]}'
curl -X PUT  $BASE/api/realms/master/clients/$CI/service-scopes -d '{"scopes":["admin:service-clients"]}'
# CI: get a token, then use the normal admin API
curl -u ci-provisioner:$SECRET -d grant_type=client_credentials -d scope=admin:service-clients $BASE/realms/master/oauth/token
curl -X POST $BASE/api/realms/acme/clients -H "Authorization: Bearer $TOKEN" -d '{"clientId":"inspections-service","name":"Inspections (service)","grantTypes":["client_credentials"]}'
curl -X PUT  $BASE/api/realms/acme/clients/$ID/service-scopes -H "Authorization: Bearer $TOKEN" -d '{"scopes":["permissions:read"]}'
```

`GET/PUT /api/realms/{realm}/clients/{id}/service-scopes` also replaces editing `service_scopes` in the database by hand, for people.

## Audit log

Every realm keeps a log of who did what, from where, and whether it worked. It is in the console under **Audit log**, and over the API:

| Method and path | What |
| --- | --- |
| `GET /api/realms/{realm}/events` | List events, newest first. Query: `category` (`authentication` or `admin`), `outcome` (`success` or `failure`), `type`, `search`, `limit`, `offset` |
| `GET /api/realms/{realm}/events/summary` | Counts for the last 24 hours: total, succeeded, failed, distinct IP addresses |

The log is read-only: there is no way to add, change or delete an event through the API.

**What is recorded**

| Category | Events |
| --- | --- |
| `authentication` | `login` (every sign-in attempt, with the email that was typed), `authorize` (refused requests only: unknown client, unregistered redirect address, bad PKCE and so on), `token` (code exchanged for tokens), `refresh`, `logout` (a refresh token revoked) |
| `admin` | Every change made through the admin API, such as `realm.update`, `user.create`, `client.rotate_secret`, `role.set_permissions` or `session.revoke`, and `admin_access` (a request to the admin API with an invalid token) |

Each event has the time, outcome, a `reason` when it failed (`wrong_password`, `unknown_user`, `account_locked`, `invalid_grant`, `redirect_uri_mismatch`, `bad_signature`, …), the person or administrator, the client or the thing changed, and where the request came from: **IP address**, **country** and **user agent**, as Cloudflare reports them (`CF-Connecting-IP`, `request.cf.country`).

- **The sign-in page still gives nothing away** ("Invalid email or password" for every failure). The log is where an administrator sees the specific reason.
- **Where events live.** Sign-ins and token activity are in the realm they happened in. Admin changes are in the realm they changed. Changes to a realm itself are also in the `master` realm, so the trail survives deleting it. Refused admin requests are only in `master`. Switch realms in the console to read each log.
- **No secrets.** Passwords, client secrets, tokens, codes and request bodies are never stored. An update keeps only the *names* of the fields it sent. Anything typed by the other side (emails, user agents) is stripped of control characters and cut to size.
- **Failures never break the request.** If an event cannot be written, the error is logged and the sign-in or admin action carries on.
- **Retention.** Events are deleted from the database after 90 days (`AUDIT_RETENTION_DAYS`), because IP addresses and user agents are personal data. The cleanup is part of the nightly archive job described below.

### Long-term archive (R2)

A Cron Trigger (`15 0 * * *`, UTC) copies each finished day of every realm to the R2 bucket bound as `AUDIT_ARCHIVE`, for SIEMs and auditors:

```
audit/{realmId}/{yyyy}/{mm}/{dd}.ndjson.gz       one JSON event per line, gzipped (absent for a day with no events)
audit/{realmId}/{yyyy}/{mm}/{dd}.manifest.json   count, first and last event id, file SHA-256, previous manifest's SHA-256
state/audit/{realmId}.json                       the last archived day (the only object that is ever overwritten)
```

- **Setup.** The CD workflow creates the bucket `authflared-audit-archive` if it does not exist (its API token needs R2 edit permission; to do it by hand, `wrangler r2 bucket create authflared-audit-archive`). Then add a bucket lock rule, once, by hand, on the `audit/` prefix for the retention you need. Leave `state/` unlocked. Archive objects are written once and never replaced, so a lock is safe.
- **Integrity.** Each manifest records the SHA-256 of the previous day's manifest, and days with no events still get a manifest, so a removed or altered day breaks the chain. Verify by recomputing the file hashes and following the chain. For tamper-proofing against someone with write access to the bucket, also keep the latest manifest hash somewhere outside it.
- **Safety.** Events are removed from the database only after their day is archived and older than the retention period. If R2 is unavailable the events stay, and the next run catches up (up to 31 days per run). Without the binding the job only enforces the retention period.
- Requests to the admin API with no `Authorization` header at all are not logged, so scanners cannot fill the log.

## Admin access

Authflared protects its own admin API and console with itself. The reserved `master` realm holds the administrators: every **active user in `master` is a full administrator** (roles do not limit administrators). The realm cannot be deleted or disabled, and its last active administrator cannot be deleted or disabled, so you cannot lock yourself out from the API.

- **The console** signs in through the normal hosted sign-in (authorization code with PKCE, public client `admin-console` in `master`). The access token stays in memory; the refresh token is kept in `sessionStorage`, so a reload keeps you signed in and closing the tab does not. "Sign out" revokes the sign-in on the server (see [Logging out](#logging-out)) and forgets the tokens on that device, and the API refuses that session's access token from then on.
- **The API**: every `/api/*` route needs `Authorization: Bearer <access token>`, except `GET /api/health`, `/api/openapi.json` and `/api/docs`. The token must be signed by a `master` key (RS256 only), be an `at+jwt` for the `admin-console` client, come from this server's `master` issuer, be unexpired, carry the `sid` of a sign-in that has not been logged out, and name a user who is still `active` in `master`, so disabling an administrator or signing out locks them out on the next request. Every failure is the same `401`. `GET /api/me` returns the signed-in administrator.
- **Multi-factor authentication** is off for administrators until you turn on **Require multi-factor authentication** in the `master` realm's settings (or `PATCH /api/realms/master` with `{"requireMfa":true}`). Each administrator then enrolls an authenticator at their next sign-in, so do this right away: turn it on, sign in from a private window, enroll and save the recovery codes, all **before** you sign out of the first window. Ask the other administrators to do the same at once, because until they do, someone with only their password could enroll first. Sign-ins that are already open are not ended. If you lose the device and the recovery codes, see [Break-glass](#operating-notes-and-open-decisions-mfa).

### Creating the first administrator

Migration `0006` creates the empty `master` realm. While it has no users, `npm run deploy` ends by printing a **setup link**, `https://<address>/realms/master/setup/<token>`. Whoever opens it chooses an email and password (at least 12 characters) and becomes the first administrator, and the `admin-console` client is registered for that address. Until then the console shows where to find the link.

- The link works once, for 24 hours, and stops working as soon as the `master` realm has any user. Only the SHA-256 of its token is stored. A new link replaces the one before it.
- Treat the log as private until you have used it. No link is printed in GitHub Actions, because the logs of a public repository are public.
- For a new link without deploying: `npm run setup-link -- https://auth.example.com`

To script it, to reset an administrator's password, or to move the console to another address, use the bootstrap script instead:

```sh
ORIGIN=https://auth.example.com ADMIN_EMAIL=you@example.com node scripts/bootstrap-admin.mjs --remote
```

`ORIGIN` is where the console is served; it becomes the client's only redirect URI (`<ORIGIN>/admin/callback`). The password (12 to 128 characters) is read from `ADMIN_PASSWORD` or prompted for without echo; only its salted hash is written. Run it again for the same email to reset that administrator's password and unlock the account, or with a new `ORIGIN` to move the console. Use `--local` for the local database. `npm run dev` seeds a development administrator, `admin@example.com` with the password `AuthFlared-dev-1`, for the local Vite (`:5173`) and Wrangler (`:8787`) addresses.

## Sign-in page design

The hosted pages (sign in, invitations, password reset, sign-out, errors) use the realm's name, logo and accent color, plus the
realm's **default design**: a layout, a light or dark mode, and for the split layouts a photo, headline and tagline.

**In the console:** Settings → Realm branding has a small configurator with a live preview. Pick *Centered*, *Image left* or
*Image right*, set the mode, accent color, photo URL, headline and tagline, and save. To give one application its own look, open
it on the Clients page and use *Sign-in page design*; anything left empty there uses the realm's design.

**Through the API:** the realm's default is the `branding` object on `PATCH /api/realms/{realm}` (null is the plain centered
card). It takes `layout`, `mode`, `heroImageUrl`, `heroHeadline` and `heroTagline`, validated exactly like the client fields below
(the logo and accent color stay realm fields of their own). Stored in `realms.branding` (migration `0018`).

Each **client** may also set a `branding` object on `POST /api/realms/{realm}/clients` or `PATCH .../clients/{id}` (null clears it; a PATCH replaces the whole object). Every field is optional; a missing one falls back to the realm:

| Field | Values |
|---|---|
| `layout` | `centered` (default, one card), `split-left` (image panel left, form right), `split-right`. The panel is hidden below 860px so the form is always first on a phone. |
| `mode` | `light`, `dark`, or `auto` (default; follows the visitor's device) |
| `accentColor` | `#rrggbb`; the button color |
| `logoUrl` | https URL, or a small inline PNG/JPEG/WebP/SVG data URL |
| `heroImageUrl` | https URL or uploaded photo path for the split panel image (cover-fit, under a dark scrim) |
| `heroHeadline`, `heroTagline` | plain text, up to 80 and 200 characters |

```json
{ "branding": { "layout": "split-left", "mode": "dark", "accentColor": "#2563eb",
                "heroImageUrl": "https://cdn.example.com/office.jpg",
                "heroHeadline": "Welcome back", "heroTagline": "Your cases, in one place" } }
```

Values that are not safe to put on a page are rejected with 422, never cleaned up. A client with no `branding` renders exactly as before (a test compares the pages byte for byte with a recording made before this feature). Stored in `clients.branding` (migration `0008`).

### Uploading a photo

In the console, choose an image layout and use **Upload photo**, then save. Or `POST /api/realms/{realm}/branding/images` with the
image as the body (`Content-Type: image/png`, `image/jpeg` or `image/webp`, up to 5 MB) and put the returned `url` in
`heroImageUrl`. `split-left` or `split-right` decides which side it is on; phones show only the form. Photos are public (the
sign-in page needs them before anyone signs in), kept in the private R2 bucket `authflared-branding` and served by the Worker.
SVG is refused. Replaced photos are not deleted from the bucket.

## Multi-factor authentication (TOTP)

A second step at sign-in, with an authenticator app (RFC 6238: SHA-1, 6 digits, 30-second steps) and single-use recovery codes.

**When it applies.** A person is asked for a code if they have a confirmed authenticator, or if their realm has `requireMfa` on and they have none yet (then they enroll right after the password). With `requireMfa` off, people who never enrolled sign in with the password alone, as before.

**Flow.** `POST .../oauth/login` verifies the password; if a second factor applies it does **not** issue the authorization code, remembers on the server who is waiting, and shows the code (or enrollment) page. `POST .../oauth/mfa` takes the user only from that server-side session, never from the form. Only a valid code (or recovery code) issues the code for the application. The password step alone no longer resets the lockout counter.

| What | How |
|---|---|
| Secret at rest | AES-256-GCM, key derived (HKDF, purpose `authflared-mfa-totp-v1`) from `SIGNING_KEY_SECRET`, bound to realm and user. **Rotating `SIGNING_KEY_SECRET` makes stored authenticator secrets unreadable** (as it already does for signing keys): reset MFA for affected users afterwards. No new secret is needed. |
| Replay | the newest accepted 30-second step is stored per factor and updated with one conditional write, so a code works once and two simultaneous requests cannot both pass |
| Brute force | every code attempt is **charged before it is checked** (one statement each: to the sign-in, max 5, and to the account, using the same lockout as wrong passwords: 5 attempts, then 15 minutes), so any number of parallel requests share the same few attempts; a success resets the account's count; the second step must finish within 5 minutes of the password |
| Recovery codes | ten per enrollment, shown once; only an HMAC-SHA256 hash is stored; each works once |
| Enrollment | allowed only when the user has no *confirmed* factor; a confirmed factor is never replaced from the sign-in page |
| Failing closed | if the Worker secret is missing, a sign-in that needs a second step is refused (503), never skipped |
| Admin reset | `POST /api/realms/{realm}/users/{id}/reset-mfa` removes the authenticator and the recovery codes (audited as `user.reset_mfa`) |
| Audit | `mfa.challenge`, `mfa.enroll_start`, `mfa.enroll`, `mfa.verify` (failures carry a reason), `mfa.recovery_used`, `mfa.locked`; never a code or a secret |

**Not in this version.** An `amr` claim in ID tokens, passkeys, email codes as a second factor, and a self-service page to enroll or regenerate recovery codes outside sign-in.

### Operating notes and open decisions (MFA)

- **Enrolling at first sign-in is trust-on-first-use.** On a realm with `requireMfa`, someone who has only a user's *password* can enroll their own authenticator before the real user does. It is audited (`mfa.enroll_start`, `mfa.enroll`), but it is inherent in the flow. Decide before any realm turns `requireMfa` on: enroll people through an invitation, or notify them when an authenticator is added.
- **Resetting MFA does not end live sessions.** `reset-mfa` is right for a lost device; for a *compromised* factor also revoke the user's sessions and refresh tokens.
- **Break-glass for the last administrator** (master realm, lost device, no recovery codes, no other admin): delete the rows with `wrangler d1 execute DB --remote --command "DELETE FROM mfa_factors WHERE user_id = '<id>'; DELETE FROM mfa_recovery_codes WHERE user_id = '<id>'; UPDATE users SET mfa_enrolled = 0 WHERE id = '<id>'"`. Keep a second administrator or saved recovery codes so this is never needed.
- **A code from the next 30-second step is accepted** (clock drift) and counts as used, so the code the app shows a moment later may be refused once; the next one works.
- **Rotating `SIGNING_KEY_SECRET`** makes stored authenticator secrets unreadable; reset MFA for affected users afterwards.

## Mobile apps (app links)

A mobile app is a **public** client that signs in with the authorization code flow and PKCE in the system browser (iOS `ASWebAuthenticationSession`, Android Custom Tabs). Its redirect URI is a private-use scheme written as a reverse domain name you control, as RFC 8252 section 7.1 recommends: `<reverse-domain>:/<path>`, for example `com.example.app:/oauth-callback`.

Rules (enforced when the client is saved): the scheme must be a lowercase reverse domain name of at least two labels (so `myapp:`, `COM.EXAMPLE.APP:`, `javascript:`, `data:` and `file:` are refused); there is a path and no host (`scheme:/path`, not `scheme://host`); no fragment or wildcard; and **only public clients** may use one (any app on a phone can claim a scheme, so a code sent there is safe only because PKCE is required and there is no client secret). A confidential (server) client still needs `https://` redirects. The token endpoint matches the redirect URI exactly, as for web clients.

## Identity providers (sign in with Google and others)

A realm can let people sign in with an account from another OpenID Connect provider. Add one under **Identity providers** in
the console (Google, Microsoft Entra ID, or any provider that publishes `/.well-known/openid-configuration`), and a
**Sign in with …** button appears on that realm's sign-in page. The button shows the provider's mark when the issuer is Google
or Microsoft.

1. In the provider's console, create an OAuth client and register the **redirect URI** the console shows
   (`https://<your-host>/realms/<realm>/oauth/idp/callback`).
2. Add the provider here with its client ID and secret. The secret is sealed with `SIGNING_KEY_SECRET` before it is stored and
   is never returned by the API. Changing the issuer or client ID needs the secret again.
3. Or use the API: `POST /api/realms/{realm}/identity-providers` (see `/api/docs`).

How it behaves:

- Authorization code flow with PKCE (S256). The ID token's signature (RS256), issuer, audience, expiry and nonce are all checked.
  The `state` is single-use and tied to the browser that started the sign-in.
- A person is found by their provider account (`sub`) first. The first time, they are matched to an existing account by email,
  and only if the provider says the email is verified (`email_verified: true`). Microsoft Entra ID does not send that claim by
  default, so add it as an optional claim or people cannot sign in.
- An existing account is linked only if its email was confirmed here or it has no password, so nobody can take over an address
  by registering it first.
- Unknown people are refused unless the provider has **Create accounts for new people** on.
- The second step still applies: a realm that requires MFA, or a person who enrolled, is asked for a code after the provider.
- The master realm (which signs administrators in) cannot use identity providers.
- Providers must use a public `https` issuer. Addresses that are IPs, `localhost` or internal names are refused.

## Contributing

Issues and pull requests are welcome; start with [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately, as
described in [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE).
