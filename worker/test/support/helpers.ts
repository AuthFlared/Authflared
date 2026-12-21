import { createTestDb } from "./d1";

/** A throwaway secret for tests only. */
export const TEST_SIGNING_KEY_SECRET = "test-only-signing-key-secret-0123456789abcdef";

/** Env for tests, with a fresh in-memory database. Extend as bindings are added to wrangler.jsonc. */
export const testEnv = (overrides: Partial<Env> = {}): Env =>
  ({
    ENVIRONMENT: "test",
    DB: createTestDb(),
    SIGNING_KEY_SECRET: TEST_SIGNING_KEY_SECRET,
    ...overrides,
  }) as unknown as Env;
