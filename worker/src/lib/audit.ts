import type { Context } from "hono";
import type { AppEnv } from "../app";
import type { AuditEventRepository } from "../repositories/audit-events";
import type { NewAuditEvent } from "../schemas/audit";

/** Where a request came from, as Cloudflare reports it. Nothing here is taken from headers a client can set freely, except the user agent. */
export function requestInfo(c: Context<AppEnv>): Pick<NewAuditEvent, "ip" | "country" | "userAgent"> {
  const cf = (c.req.raw as { cf?: { country?: string } }).cf;
  return {
    ip: c.req.header("cf-connecting-ip") ?? null,
    country: cf?.country ?? c.req.header("cf-ipcountry") ?? null,
    userAgent: c.req.header("user-agent") ?? null,
  };
}

/**
 * Writes an audit event with the request's IP, country and user agent. A failure to write is logged and swallowed:
 * a problem with the log must never break a sign-in or an admin action.
 */
export async function audit(c: Context<AppEnv>, repository: AuditEventRepository, event: NewAuditEvent): Promise<void> {
  try {
    await repository.record({ ...requestInfo(c), ...event });
  } catch (error) {
    console.error("Could not write an audit event", error instanceof Error ? error.message : error);
  }
}
