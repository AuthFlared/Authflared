# Threat model

What Authflared protects, who it defends against, how, and where it does not. It describes the code on `main`. The project's own maintainers wrote it; it is **not** an independent security review, and there has not been one yet.

If you find a way around something written here, please [report it privately](../SECURITY.md#reporting-a-vulnerability).

## What is worth attacking

| Asset | If it is lost |
| --- | --- |
| A realm's private signing key | Anyone can create tokens for any user of that realm |
| `SIGNING_KEY_SECRET` | With a copy of the database, every realm's signing keys, authenticator secrets and identity provider secrets |
| An administrator's sign-in | Full control of every realm |
| Passwords, codes, sessions and refresh tokens | One person's account, or one application's access |
| The audit log | You can no longer tell what happened |

## What it trusts

Authflared runs as one Cloudflare Worker with a D1 database and R2 buckets. It trusts:

- **Your Cloudflare account and everyone who can change it.** Whoever can deploy the Worker, read its secrets or write to D1 can become anyone. Nothing in the application can prevent that.
- **Your repository and its build,** because pushing to it deploys code.
- **Every active user of the `master` realm.** They are all full administrators.
- **An identity provider you connect,** for who its users are and which of their email addresses are verified.

It does not trust browsers, applications, people signing in, machine clients, or anything that arrives in a request.

## Who it defends against

### Someone on the internet with no account

| Attack | Defence |
| --- | --- |
| Guessing passwords | The account locks for 15 minutes after five failures, counted before the password is checked, so parallel attempts gain nothing. Password sign-in is limited to 30 a minute per IP address |
| Finding out who has an account | The same message for every failed sign-in, and an unknown email costs the same password check. Password reset and emailed codes answer the same for every address |
| Guessing an emailed code | It works once, for 10 minutes, and dies after five wrong guesses, which also count towards the lockout |
| Submitting a sign-in form from another site | Each attempt is tied to a cookie and a matching form field, and cross-origin posts are refused |
| Framing or injecting into a sign-in page | Framing is refused, and a Content-Security-Policy allows only the page's own content |
| Becoming the first administrator of a new deployment | Needs the one-time setup link from the deployment log. It expires after 24 hours and stops working once an administrator exists |

### A malicious or broken application

| Attack | Defence |
| --- | --- |
| Sending a code to another address | Redirect addresses must match a registered one exactly. No wildcards or prefixes |
| Using a stolen authorization code | PKCE (S256) is always required for public clients and is on by default for the rest. A code is tied to its client and address, and any attempt to redeem it uses it up. A later attempt also ends the sign-in the first one started, if the client uses refresh tokens |
| Reusing a stolen refresh token | With rotation, reusing a spent token ends the whole sign-in it came from. Public clients always rotate |
| Reading about another application's users | Introspection only answers for tokens issued to the client that asks |
| Getting in after access was removed | User, client and role are checked again at every code exchange, refresh and UserInfo call |

### A user or client of another realm

Each realm has its own users, clients, signing keys, issuer and session cookie. Code that reads realm data is given a repository bound to one realm and never takes a realm id from a request body. Tokens are checked against that realm's keys and issuer only.

### A leaked machine credential

A service account gets only the scopes and roles an administrator gave it, and its token cannot pass for a person. In the `master` realm the one scope a machine can hold manages limited service accounts in other realms. It cannot reach users, roles, realm settings or `master` itself.

### A dishonest or intercepted identity provider

The signature, issuer, audience, expiry and nonce of the provider's ID token are all checked, and `state` works once and only in the browser that started. An existing account is linked only when the provider says the email is verified, and the account's own email was confirmed or it has no password. Provider addresses must be public `https` names. The `master` realm cannot use identity providers.

### Someone who can read the database, but not the Worker's secrets

| Stored | How |
| --- | --- |
| Passwords | Salted PBKDF2-HMAC-SHA256, 100,000 iterations |
| Client secrets, refresh tokens, authorization codes, session, invitation, reset and setup tokens | SHA-256 of a long random value |
| Recovery codes and emailed codes | Keyed hashes, which need the Worker's secret to guess |
| Signing keys, authenticator secrets, identity provider secrets | AES-256-GCM, tied to their owner so a copied row does not decrypt |
| Names, email addresses, audit events with IP addresses | **Readable** |

They could still try to guess weak passwords offline. Someone who can **write** to the database can take over any account.

## Known weaknesses

- **Administrators cannot be required to use a second factor.** Use long, unique passwords and put the console behind something like Cloudflare Access. Admin roles and required MFA are on the [roadmap](../README.md#roadmap).
- **All administrators have full power.** There is no read-only or single-realm administrator.
- **Password hashing is weaker than current OWASP guidance,** because Workers allows at most 100,000 PBKDF2 iterations. The lockout limits online guessing, not guessing against a stolen database.
- **`SIGNING_KEY_SECRET` cannot be changed** without losing what it encrypts. If it leaks together with the database, there is no clean recovery yet.
- **Access tokens cannot be recalled.** An application that only checks the signature accepts one until it expires, 15 minutes by default. Introspection, UserInfo and the admin API see a sign-out at once.
- **The first person to enrol a second factor wins.** Where MFA is required but not set up yet, someone who already has the password could enrol their own authenticator.
- **Anyone can lock an account for 15 minutes** by entering wrong passwords for it. That is the price of the lockout.
- **The console keeps its refresh token in `sessionStorage`,** so a script running in the console could steal it. A strict Content-Security-Policy is the defence, and the token rotates on every use.
- **Audit logging does not block.** If an event cannot be written, the sign-in or change still goes through.
- **The audit archive shows tampering but cannot prevent it** unless you add an R2 bucket lock (`npm run audit-lock -- <days>`), which someone who may change the bucket's settings can remove. Someone who can rewrite the whole bucket can rebuild the chain of hashes, so keep the latest one elsewhere.

## Out of scope

A compromised Cloudflare account, administrator or user device, large-scale denial of service, and flaws in Cloudflare itself. See the [security policy](../SECURITY.md#scope).

## What backs this up

Automated tests cover the sign-in, token, realm separation and lockout rules above and run on every change. They were written by the same project, so they show that the code does what we intended, not that the intention is right. An independent review would be very welcome.

We also ran the OpenID Foundation's conformance suite (v5.3.5, Config and Basic plans) on our own machine against 0.2.0. Of 36 tests, 33 passed, and 3 end in a screenshot for a person to check, which we did. None failed, gave a warning or was skipped. The suite signs in more often than the limit of 30 a minute per address allows, so that limit was raised for the run. That is not a certification, and it tests the protocol, not security.
