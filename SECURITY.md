# Security Policy

Authflared is an Identity Provider. A flaw in it can expose every application that trusts it, so we take reports seriously and ask that you disclose them privately.

## Project status

Authflared is pre-release (`0.x`) and has **not had an independent security review**. Do not use it to protect production systems until a stable release says otherwise.

The [threat model](docs/threat-model.md) says what it defends against, how, and where it does not.

## Reporting a vulnerability

**Please do not open a public issue, pull request, or discussion for a security problem.**

Report it through GitHub's private vulnerability reporting: open the **Security** tab of the repository, then **Report a vulnerability**, or go straight to the [report form](https://github.com/Authflared/Authflared/security/advisories/new). Only the maintainers can see it.

Please include:

- A description of the issue and its impact.
- Steps to reproduce, or a proof of concept.
- The affected commit or version, and your deployment setup if relevant.

You don't need a polished write-up. A clear reproduction is enough.

## What to expect

| Step | Target |
| --- | --- |
| Acknowledge your report | within 3 business days |
| Initial assessment and severity | within 7 days |
| Fix or mitigation plan for confirmed issues | within 30 days, sooner for critical issues |
| Public disclosure | after a fix is available, coordinated with you |

We will keep you updated, credit you in the advisory if you want that, and will not take legal action against good-faith research that follows this policy.

## How fixes reach you

Fixes are made for the newest release only. A security fix is published as a release together with a GitHub security advisory, and the admin console of every older deployment then shows **Security update available**. See [Updating](README.md#updating).

## Scope

In scope:

- The Worker (`worker/`), including the authorization, token, and admin API endpoints.
- The hosted sign-in pages and the admin console (`web/`).
- Database migrations and the repository layer, including any way to read or change another realm's data.

Of particular interest:

- Authentication or authorization bypass, including MFA bypass.
- Open redirects, `redirect_uri` validation bypass, authorization code or token leakage or replay.
- PKCE bypass, `state` or `nonce` handling flaws, and mix-up attacks.
- Cross-realm data access (tenant isolation failures).
- Token forgery, signing key exposure, or algorithm confusion.
- Account enumeration, lockout bypass, and CSRF, XSS, or clickjacking on hosted pages.
- Secrets (client secrets, passwords, codes) stored or logged in recoverable form.

Out of scope:

- Findings that need a compromised Cloudflare account, a compromised administrator, or physical access to a user's device.
- Denial of service through volumetric traffic, which Cloudflare's platform controls handle.
- Reports from automated scanners with no demonstrated impact.
- Missing security headers on non-sensitive static assets.
- Issues in third-party dependencies with no exploitable path in Authflared (please report those upstream).
- The seeded development data and the dev password in `db/seed.dev.sql`. They exist only for local use and must never be run in production.

## Supported versions

Until the first stable release, only the latest commit on the default branch receives fixes. After 1.0 this table will list supported release lines.

| Version | Supported |
| --- | --- |
| `main` (pre-release) | yes |

## Known limitations

These are documented rather than hidden:

- Password hashing uses PBKDF2-HMAC-SHA256 at the 100,000-iteration limit Cloudflare Workers allows, which is below current OWASP guidance. Account lockout (five failures, 15 minutes) and a per-IP limit on password sign-in compensate, and a stronger option is planned.
- In a realm that requires MFA, people enroll their authenticator at their first sign-in, so someone who knows only the
  password could enroll first. See the README's MFA operating notes.

- `SIGNING_KEY_SECRET` cannot be changed without losing what it encrypts: signing keys, authenticator secrets and identity provider
  secrets.
- Every user of the `master` realm is a full administrator, and administrators cannot be required to use a second factor.

## Hardening your deployment

- Keep secrets in Wrangler secrets, never in `wrangler.jsonc` or the repository (`.dev.vars` is for local use only).
- Serve only over HTTPS and restrict who can reach the admin API and console, for example with Cloudflare Access.
- Register exact `https://` redirect URIs and enable "Require PKCE" for every client you can.
- Keep dependencies up to date and apply releases promptly.
