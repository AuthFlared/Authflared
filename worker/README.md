# Authflared Worker

The identity provider itself: a single Cloudflare Worker built with [Hono](https://hono.dev) and
`@hono/zod-openapi`, storing data in D1. It serves the admin API, the OAuth 2.0 / OIDC endpoints, the hosted sign-in
pages, and (from the same origin) the admin console built from `web/`.

## Layout

```
worker/
├── src/
│   ├── index.ts          Entry point: builds the app and registers everything below
│   ├── routes.ts         Middleware order and route mounting (registerRoutes)
│   ├── openapi.ts        Publishes the OpenAPI document
│   ├── docs.ts           Interactive API reference page
│   ├── app.ts            AppEnv (what handlers can read from the context) and createApp()
│   ├── env.d.ts          Secrets that are not in the generated worker-configuration.d.ts
│   ├── contract/         OpenAPI route definitions (createRoute) and the shared 401/422/pagination pieces
│   ├── routes/           HTTP handlers only, one file per resource or flow
│   ├── middleware/       Repository wiring and realm scoping, admin auth, service auth, admin audit
│   ├── repositories/     The only code that touches the database (Drizzle); schema.ts mirrors migrations/
│   ├── schemas/          Zod schemas for requests, responses, and domain types (also the OpenAPI source)
│   ├── domain/           Pure rules that do not touch HTTP or the database
│   ├── lib/              Crypto and helpers: jwt, password hashing, TOTP, sealing, tokens, QR, audit, issuer
│   └── views/            Server-rendered HTML for sign-in, invitations, and errors
└── test/
    ├── unit/             Pure logic, repositories, views, and architecture rules
    ├── integration/      Requests through the whole app against an in-memory SQLite database
    ├── support/          Shared test helpers (test env, admin sign-in, D1 shim)
    └── fixtures/
```

Database migrations live in the repository's `migrations/` folder, not here.

## Rules the tests enforce

`test/unit/architecture.test.ts` fails the build if these are broken:

- Only `repositories/` touches the database (Drizzle ORM over D1), and only repositories and the scoping middleware touch the
  `DB` binding. Nothing outside `repositories/` imports the schema or `drizzle-orm`.
- Every realm-owned table is used by exactly one repository, which extends `ScopedRepository` and is bound to a single realm.
  Every query in it starts from `this.inRealm(table, ...)`, which adds the realm filter. Route handlers get the realm from
  the URL via `withRealmScope`, never from the request body.
- `repositories/schema.ts` must match `migrations/` exactly (`test/unit/schema.test.ts`).

## Common tasks

**Add an API route.** Define it with `createRoute` in `contract/` (spread `adminResponses` into its responses), write the
handler in `routes/`, mount it in `src/routes.ts`, add `withRealmScope` for any
`/api/realms/:realm/...` path, then run `npm run api` from the repository root and commit `api/openapi.json` and
`web/src/api/schema.d.ts`.

**Add a realm-owned table.** Add a migration, mirror it in `repositories/schema.ts` (same columns, types, nullability and
defaults), write a repository extending `ScopedRepository`, wire it into `Repositories` in `app.ts` and
`middleware/repositories.ts`, and add the table to `realmTables` in the architecture test.

**Run the tests.** `npm run test:worker` from the repository root. Run `npm run types` first on a fresh checkout to
generate `worker-configuration.d.ts`.
