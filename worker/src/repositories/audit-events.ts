import { and, asc, count, countDistinct, desc, eq, gt, gte, lt, min, or, sql } from "drizzle-orm";
import type { AuditEvent, AuditEventListFilter, AuditSummary, NewAuditEvent } from "../schemas/audit";
import { auditEvents } from "./schema";
import { ScopedRepository } from "./scoped";
import { isoFromSeconds } from "./sql";

const toEvent = (row: typeof auditEvents.$inferSelect): AuditEvent => ({
  id: row.id,
  occurredAt: isoFromSeconds(row.occurredAt),
  category: row.category,
  type: row.type,
  outcome: row.outcome,
  reason: row.reason,
  actorId: row.actorId,
  actorEmail: row.actorEmail,
  clientId: row.clientId,
  targetType: row.targetType,
  targetId: row.targetId,
  targetLabel: row.targetLabel,
  ip: row.ip,
  country: row.country,
  userAgent: row.userAgent,
  details: JSON.parse(row.details),
});

/** How long events are kept. IP addresses and user agents are personal data, so the log does not grow forever. */
export const AUDIT_RETENTION_DAYS = 90;
const DAY = 86_400;

/** A position in the log: events are ordered by time, then id. */
export type AuditCursor = { occurredAt: number; id: string };

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Free text from outside (user agents, typed emails) is cut to size and stripped of control characters before it is stored. */
const clean = (value: string | null | undefined, max: number) => {
  if (value === null || value === undefined) return null;
  // eslint-disable-next-line no-control-regex
  const text = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, max);
  return text === "" ? null : text;
};

/** The audit log of exactly one realm. */
export class AuditEventRepository extends ScopedRepository {
  async record(event: NewAuditEvent, now = nowSeconds()): Promise<void> {
    await this.orm.insert(auditEvents).values({
      id: crypto.randomUUID(),
      realmId: this.realmId,
      occurredAt: now,
      category: event.category,
      type: clean(event.type, 64) ?? "",
      outcome: event.outcome,
      reason: clean(event.reason, 120),
      actorId: clean(event.actorId, 64),
      actorEmail: clean(event.actorEmail, 254),
      clientId: clean(event.clientId, 128),
      targetType: clean(event.targetType, 32),
      targetId: clean(event.targetId, 64),
      targetLabel: clean(event.targetLabel, 254),
      ip: clean(event.ip, 64),
      country: clean(event.country, 8),
      userAgent: clean(event.userAgent, 300),
      details: JSON.stringify(event.details ?? {}),
    });
  }

  /** Deletes events older than the retention period. The daily archive job calls this; it is not tied to writes. */
  async purgeExpired(now = nowSeconds()): Promise<void> {
    await this.purgeBefore(now - AUDIT_RETENTION_DAYS * DAY);
  }

  /** Deletes events that happened before `cutoff` (Unix seconds). */
  async purgeBefore(cutoff: number): Promise<void> {
    await this.orm.delete(auditEvents).where(this.inRealm(auditEvents, lt(auditEvents.occurredAt, cutoff)));
  }

  /** When the oldest event happened (Unix seconds), or null for an empty log. */
  async earliest(): Promise<number | null> {
    const [row] = await this.orm
      .select({ first: min(auditEvents.occurredAt) })
      .from(auditEvents)
      .where(this.inRealm(auditEvents));
    return row?.first ?? null;
  }

  /**
   * Events in [from, to) oldest first, for the archive. `after` is the position of the last event already read, so a caller
   * can walk a large day in batches without skipping or repeating any. `next` is null when the batch was the last one.
   */
  async batchBetween(
    from: number,
    to: number,
    after: AuditCursor | null,
    limit: number,
  ): Promise<{ events: AuditEvent[]; next: AuditCursor | null }> {
    const a = auditEvents;
    const rows = await this.orm
      .select()
      .from(a)
      .where(
        this.inRealm(
          a,
          gte(a.occurredAt, from),
          lt(a.occurredAt, to),
          after
            ? or(gt(a.occurredAt, after.occurredAt), and(eq(a.occurredAt, after.occurredAt), gt(a.id, after.id)))
            : undefined,
        ),
      )
      .orderBy(asc(a.occurredAt), asc(a.id))
      .limit(limit);
    const last = rows.at(-1);
    return {
      events: rows.map(toEvent),
      next: last && rows.length === limit ? { occurredAt: last.occurredAt, id: last.id } : null,
    };
  }

  async list(filter: AuditEventListFilter): Promise<{ events: AuditEvent[]; total: number }> {
    const where = this.filter(filter);
    const rows = await this.orm
      .select()
      .from(auditEvents)
      .where(where)
      .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id))
      .limit(filter.limit)
      .offset(filter.offset);
    const [counted] = await this.orm.select({ total: count() }).from(auditEvents).where(where);
    return { events: rows.map(toEvent), total: counted?.total ?? 0 };
  }

  /** Counts for the last 24 hours. */
  async summary(now = nowSeconds()): Promise<AuditSummary> {
    const [row] = await this.orm
      .select({
        total: count(),
        succeeded: sql<number>`COALESCE(SUM(${auditEvents.outcome} = 'success'), 0)`,
        failed: sql<number>`COALESCE(SUM(${auditEvents.outcome} = 'failure'), 0)`,
        uniqueIps: countDistinct(auditEvents.ip),
      })
      .from(auditEvents)
      .where(this.inRealm(auditEvents, gte(auditEvents.occurredAt, now - DAY)));
    return row ?? { total: 0, succeeded: 0, failed: 0, uniqueIps: 0 };
  }

  private filter(filter: Pick<AuditEventListFilter, "category" | "outcome" | "type" | "search">) {
    const term = filter.search?.trim().toLowerCase();
    const a = auditEvents;
    return this.inRealm(
      a,
      filter.category ? eq(a.category, filter.category) : undefined,
      filter.outcome ? eq(a.outcome, filter.outcome) : undefined,
      filter.type ? eq(a.type, filter.type) : undefined,
      term
        ? sql`(instr(lower(COALESCE(${a.actorEmail}, '')), ${term}) > 0 OR instr(lower(COALESCE(${a.clientId}, '')), ${term}) > 0
            OR instr(lower(COALESCE(${a.targetLabel}, '')), ${term}) > 0 OR instr(COALESCE(${a.ip}, ''), ${term}) > 0
            OR instr(${a.type}, ${term}) > 0 OR instr(lower(COALESCE(${a.reason}, '')), ${term}) > 0)`
        : undefined,
    );
  }
}
