import type { Context } from "hono";
import type { AppEnv } from "../app";

/** Runs `work` after the response when the runtime allows it, so a known address cannot be told apart by how long the answer took. */
export function afterResponse(c: Context<AppEnv>, work: () => Promise<void>): Promise<void> | void {
  const guarded = work().catch(() => undefined);
  try {
    c.executionCtx.waitUntil(guarded);
  } catch {
    return guarded; // no execution context (tests): finish before answering
  }
}
