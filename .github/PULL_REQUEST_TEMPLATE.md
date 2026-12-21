## What and why

## Checklist

- [ ] `npm run type-check` and `npm test` pass
- [ ] If a route or schema changed: ran `npm run api` and committed the regenerated files
- [ ] If the database changed: added a new migration (never edited an old one) and mirrored it in `worker/src/repositories/schema.ts`
- [ ] Tests cover the change, including the failure case for anything security-related
- [ ] No secrets, real email addresses, or unrelated reformatting in the diff
