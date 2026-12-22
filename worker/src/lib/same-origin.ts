import type { Context } from "hono";
import type { AppEnv } from "../app";

/** Whether a form post says it came from another site: a forgery attempt, whatever it carries. */
export function isCrossOrigin(c: Context<AppEnv>): boolean {
  const origin = c.req.header("origin");
  return origin !== undefined && origin !== "" && origin !== new URL(c.req.url).origin;
}
