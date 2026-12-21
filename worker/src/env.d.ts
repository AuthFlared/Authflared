// Secrets are not in the generated worker-configuration.d.ts (that file is gitignored and only knows about wrangler.jsonc),
// so the ones this code reads are declared here. Locally they come from .dev.vars; in production, `wrangler secret put`.
interface Env {
  /** At least 32 characters of randomness. Encrypts the realms' private signing keys at rest. */
  SIGNING_KEY_SECRET?: string;
}
