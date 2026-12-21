import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { call } from "@/api/result";
import type { components } from "@/api/schema";

export type AuditEvent = components["schemas"]["AuditEvent"];
export type AuditSummary = components["schemas"]["AuditSummary"];
export type AuditFilter = { search: string; outcome?: AuditEvent["outcome"]; category?: AuditEvent["category"] };

export const AUDIT_PAGE_SIZE = 25;

/** Counts for the last 24 hours. Used by the Overview and by the Audit log page. */
export function useAuditSummary(realm: string) {
  const [summary, setSummary] = useState<AuditSummary | null>(null);
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++latest.current;
    const result = await call(() => api.GET("/api/realms/{realm}/events/summary", { params: { path: { realm } } }));
    // Ignore answers that arrive after the realm changed or a newer request started.
    if (request === latest.current) setSummary(result.ok ? result.value : null);
  }, [realm]);
  useEffect(() => {
    setSummary(null);
    void refresh();
  }, [refresh]);
  return { summary, refresh };
}

/** A realm's audit events, newest first, filtered and paged on the server. Switching realms starts from an empty list. */
export function useAuditEvents(realm: string, filter: AuditFilter, pageSize = AUDIT_PAGE_SIZE) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const load = useCallback(
    async (offset: number) => {
      const request = ++latest.current;
      setLoading(true);
      setError(null);
      const result = await call(() =>
        api.GET("/api/realms/{realm}/events", {
          params: {
            path: { realm },
            query: {
              search: filter.search || undefined,
              outcome: filter.outcome,
              category: filter.category,
              limit: pageSize,
              offset,
            },
          },
        }),
      );
      if (request !== latest.current) return;
      setLoading(false);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setTotal(result.value.total);
      setEvents((current) => (offset === 0 ? result.value.events : [...current, ...result.value.events]));
    },
    [realm, filter.search, filter.outcome, filter.category, pageSize],
  );

  useEffect(() => {
    setEvents([]);
    setTotal(0);
    void load(0);
  }, [load]);

  return {
    events,
    total,
    loading,
    error,
    hasMore: events.length < total,
    loadMore: () => load(events.length),
    reload: () => load(0),
  };
}
