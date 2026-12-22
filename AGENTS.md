# AGENTS.md

Guidance for AI coding agents (and a quick orientation for people) working in this repository.

## What this is

Authflared is an OAuth 2.0 / OpenID Connect identity provider that runs as one Cloudflare Worker with a D1 database.
It also serves its own React admin console from the same origin. It is pre-release; read `SECURITY.md` before changing
anything security-sensitive.

| Path          | What                                                                        |
| ------------- | --------------------------------------------------------------------------- |
| `worker/`     | The Worker: Hono + `@hono/zod-openapi`. See `worker/README.md`.             |
| `web/`        | The admin console: React + Vite. See `web/README.md`.                       |
| `migrations/` | D1 SQL migrations, numbered, applied in order.                              |
| `api/`        | `openapi.json`, generated from the Worker's route schemas. Do not hand-edit. |
| `scripts/`    | Dev server, first-admin bootstrap, OpenAPI export.                          |
| `db/`         | Development seed data (example.com addresses only).                         |

## Commands (run from the repository root)

```sh
npm install              # also installs the git hooks
npm run types            # generate worker/worker-configuration.d.ts (needed once per checkout, before typecheck)
npm run dev              # Worker + console
npm run typecheck        # tsc for worker and web
npm test                 # all tests; test:worker / test:web for one side
npm run format           # Prettier on everything; format:check to verify
npm run api              # regenerate api/openapi.json and web/src/api/schema.d.ts after changing a route
```

Git hooks (via `simple-git-hooks`): `pre-commit` formats staged files with Prettier and runs the full type-check;
`pre-push` runs the test suite. Do not bypass them with `--no-verify`; fix the cause instead.

## Rules that matter

- **Only `worker/src/repositories/` touches the database.** Queries are written with Drizzle ORM against
  `repositories/schema.ts`. Every realm-owned table is used by exactly one repository that extends `ScopedRepository`, and every
  query in it is filtered with `this.inRealm(...)`. Routes take the realm from the URL through `withRealmScope`, never from a
  request body. `worker/test/unit/architecture.test.ts` enforces this; when you add a realm-owned table, add it to
  `realmTables` there.
- **`migrations/*.sql` is the source of truth, `repositories/schema.ts` mirrors it by hand.** `test/unit/schema.test.ts` fails if
  a column, type, nullability or default differs. Change both together; never generate or edit migrations from the schema.
- **The API contract is the code.** Routes are defined with `createRoute` and Zod. After any route or schema change, run
  `npm run api` and commit the regenerated `api/openapi.json` and `web/src/api/schema.d.ts`. CI-style check: `npm run api:check`.
  Never edit those two files by hand.
- **Contract and handlers are separate.** `createRoute` definitions live only in `worker/src/contract/`; handlers in
  `worker/src/routes/` import them. Every admin route spreads `adminResponses` (401, 422). Public routes set `security: []`.
- **Every list endpoint is paginated** with `limit`/`offset` (`PaginationQuerySchema`) and returns `total`. A list screen
  in the console must page through it ("Load more"), never assume one response holds everything.
- **Migrations are append-only.** Add a new numbered file in `migrations/`; never edit one that has shipped.
- **Do not export plain constants from `worker/src/index.ts`.** The Workers runtime treats every named export of the entry
  module as an entrypoint. Put shared constants in the module that owns them (for example `worker/src/domain/`).
- **Secrets stay out of the repo.** Local secrets live in `.dev.vars` (gitignored; see `.dev.vars.example`). Use
  `example.com` addresses in seed data, fixtures, and tests, never real ones.
- **Admin console imports.** Use the `@/` alias for anything outside the current folder. Features live in
  `web/src/features/<name>/`; `components/`, `hooks/`, `lib/` and `api/` must not depend on features (the one exception is
  `api/client.ts` using the session helpers in `features/auth`). Data access goes through a feature's `use*.ts` hooks.

## Naming (worker)

The suffix says what a thing is. `worker/test/unit/architecture.test.ts` enforces the first three.

- Zod schemas end in `Schema` (`UserSchema`, `UserListQuerySchema`); shared response helpers end in `Response`.
- Repository classes end in `Repository` (`RealmRepository`). Errors a repository throws end in `Error`.
- What every way of signing in shares lives in `worker/src/sign-in/`. After accepting a first factor, a route calls
  `continueSignIn`, never `finishSignIn`, so the second-factor rule cannot be skipped.
- Routers exported from `routes/` end in `Routes` (`userRoutes`).
- Middleware is named for what it does: `with…` adds something to the context, `require…` guards a route.
- Types inferred from a schema drop the suffix (`User` from `UserSchema`).

## Style

- Prettier decides formatting (`.prettierrc.json`: 120 columns, double quotes, trailing commas). Do not hand-wrap to a
  different width. `.editorconfig` covers the rest.
- TypeScript is `strict` in both packages. Avoid `any` and non-null assertions outside tests.
- Keep comments for the why, not the what. Tests sit next to the code they cover in `web/`, and under `worker/test/`
  (`unit/`, `integration/`, helpers in `support/`) for the Worker.

## Before you finish a change

1. `npm run typecheck` and `npm test` pass.
2. If you touched a route or schema: `npm run api`, and the regenerated files are included.
3. If you added behaviour, there is a test for it, including the failure case for anything security-related.
4. Nothing in the diff is a secret, a real email address, or an unrelated reformat.
