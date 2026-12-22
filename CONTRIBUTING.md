# Contributing to Authflared

Thanks for helping. Authflared is an identity provider, so changes are reviewed with extra care for security and for
keeping realms isolated from each other.

## Getting set up

You need Node 24 (see `.nvmrc`) and a Cloudflare account only if you deploy.

```sh
npm install        # also installs the git hooks
npm run types      # generate the Worker's type definitions (once per checkout)
npm run dev        # Worker on :8787, admin console with hot reload on :5173
```

`npm run dev` creates a local `.dev.vars`, applies the migrations to a local D1 database and seeds a development
administrator (`admin@example.com`, password in the README). Nothing leaves your machine.

## Before you open a pull request

```sh
npm run format:check
npm run type-check
npm test
npm run api:check    # fails if api/openapi.json or web/src/api/schema.d.ts is stale; run `npm run api` to fix
```

The same checks run in CI. The git hooks format staged files and type-check on commit, and run the tests on push.

## How the code is organised

Read [AGENTS.md](AGENTS.md) first. It is written for coding agents but is the shortest accurate description of the layout,
the rules the tests enforce, and the naming conventions. Then see [worker/README.md](worker/README.md) and
[web/README.md](web/README.md).

The rules that most often catch contributors:

- Only `worker/src/repositories/` touches the database, and every query there goes through `this.inRealm(...)`.
- `migrations/*.sql` is the source of truth. Add a new numbered migration, never edit one that has shipped, and mirror the
  change in `worker/src/repositories/schema.ts`.
- OpenAPI route definitions live in `worker/src/contract/`, handlers in `worker/src/routes/`. Every list endpoint is
  paginated.

## Pull requests

- Keep them focused. A refactor and a behaviour change belong in separate pull requests.
- Add or update tests. For anything security-relevant, test the failure case too.
- Describe the why, not just the what.

## Security problems

Do not open a public issue. Follow [SECURITY.md](SECURITY.md).

## License

By contributing you agree that your contribution is licensed under the Apache License 2.0, the same as the project.

## Releasing (maintainers)

1. In a pull request, set the version in `release.json`, and rename the
   changelog's `Unreleased` section to `[x.y.z] - <date>` with a new empty `Unreleased` above it. If it fixes a security problem, set
   `lastSecurityRelease` in `release.json` to the same version, and otherwise leave that field as it is. The version in
   `package.json` stays `0.0.0`: the Deploy to Cloudflare button edits the line next to it, so changing it would conflict in every copy.
2. After merging, tag that commit on `main` and push the tag: `git tag vx.y.z && git push origin vx.y.z`. The release workflow
   checks that everything agrees and publishes it.

Prepare a security fix in a private GitHub security advisory, not a public pull request, and publish the advisory with the release.
