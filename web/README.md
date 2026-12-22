# Authflared admin console

The React single-page app for managing realms, clients, users, and the audit log. It is built with Vite and served by the
Authflared Worker from the same origin (see `assets` in the root `wrangler.jsonc`). It talks to the Worker only through the
typed API client generated from `api/openapi.json`.

## Develop

From the repository root:

```sh
npm install
npm run dev        # Worker + admin console together (see scripts/dev.mjs)
npm run dev:web    # console only, with Vite proxying /api, /realms, /oauth to a running `wrangler dev`
npm run test:web   # Vitest + Testing Library (jsdom)
npm run typecheck  # tsc for the Worker and the console
npm run build:web  # production build into web/dist
```

If you change an API route, regenerate the client types with `npm run api` and commit `web/src/api/schema.d.ts`.
Never edit that file by hand.

## Layout

```
web/
├── index.html
├── public/assets/        Static files served as-is (logo, favicon)
└── src/
    ├── main.tsx          Entry point: styles, <AuthGate>, <App>
    ├── app/              The shell: App.tsx (state + layout), routes.ts (pages and URLs), storage.ts, Gates.tsx
    ├── features/         One folder per area of the product; everything a feature needs lives together
    │   ├── auth/         OIDC sign-in for the console itself (PKCE), AuthGate, current administrator
    │   ├── overview/     Realm overview page
    │   ├── clients/      OAuth/OIDC clients: page, form, data hooks
    │   ├── users/        Realm users: page, forms, data hooks
    │   ├── audit-log/    Audit log page and data hooks
    │   ├── realms/       Realm context, switcher, branding, lifecycle, create form, data hooks
    │   ├── roles/        Roles: page, members, permissions, data hooks
    │   ├── sessions/     Live sign-in sessions
    │   ├── identity-providers/ Sign in with Google, Microsoft or any OpenID Connect provider
    │   ├── settings/     Realm settings page
    │   └── documentation/ In-app getting-started page
    ├── components/       Shared UI with no product knowledge: ui.tsx primitives, Dialog, ConfirmDialog
    ├── layout/           Sidebar and profile menu
    ├── hooks/            Generic hooks (useDebounced, useDismiss)
    ├── lib/              Pure helpers (format.ts, url.ts)
    ├── api/              client.ts (openapi-fetch), result.ts, schema.d.ts (generated)
    ├── styles/           Global CSS; index.css lists the files in cascade order
    └── test/             Test setup and the fake API used by component tests
```

### Conventions

- **Imports.** `@/` means `web/src/`. Use it for anything outside the current folder; use `./` within a folder.
- **Dependencies point inward.** `features/*` may use `components/`, `hooks/`, `lib/`, `api/`, and (sparingly) other
  features' hooks or types. `components/`, `hooks/`, `lib/`, and `api/` must not import from `features/`, except that
  `api/client.ts` needs the session helpers in `features/auth`.
- **Data access** lives in a feature's `use*.ts` hooks. Components do not call `api` directly.
- **Tests** sit next to the code they cover (`*.test.tsx`). `App.test.tsx` and `AuditLogPage.test.tsx` render the whole app
  against `test/fakeApi.ts`; keep new tests of that kind free of real network calls.
- **Styles.** Plain global CSS with class names. Later files in `styles/index.css` override earlier ones, so add new rules in
  the file for the area they belong to and keep the import order.
