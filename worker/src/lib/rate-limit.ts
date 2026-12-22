import type { Context } from "hono";
import type { AppEnv } from "../app";

/** The caller's address as Cloudflare reports it. A client cannot set this header itself. */
export const clientIp = (c: Context<AppEnv>) => c.req.header("cf-connecting-ip") ?? "unknown";

/**
 * Whether every key is still within the limit of a rate limiting binding (declared in wrangler.jsonc). Without the binding,
 * as in local tests, there is no limit. Cloudflare counts per location and approximately, so this slows a flood down; exact
 * limits, such as the account lockout, are kept in the database.
 */
export async function withinLimit(limiter: RateLimit | undefined, ...keys: string[]): Promise<boolean> {
  if (!limiter) return true;
  for (const key of keys) if (!(await limiter.limit({ key })).success) return false;
  return true;
}
