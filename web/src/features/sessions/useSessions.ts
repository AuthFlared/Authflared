import { useCallback, useEffect, useState } from "react";
import { api } from "@/api/client";
import { call, failure, unreachable, type ApiResult } from "@/api/result";
import type { components } from "@/api/schema";

export type Session = components["schemas"]["Session"];

export const PAGE_SIZE = 25;

/** A realm's signed-in sessions, paged on the server. */
export function useSessions(realm: string) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(
    async (offset: number) => {
      setLoading(true);
      const result = await call(() =>
        api.GET("/api/realms/{realm}/sessions", {
          params: { path: { realm }, query: { limit: PAGE_SIZE, offset } },
        }),
      );
      setLoading(false);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setError("");
      setTotal(result.value.total);
      setSessions((current) => (offset === 0 ? result.value.sessions : [...current, ...result.value.sessions]));
    },
    [realm],
  );

  useEffect(() => {
    setSessions([]);
    setTotal(0);
    void load(0);
  }, [load]);

  const revoke = async (id: string): Promise<ApiResult<null>> => {
    try {
      const { error: problem } = await api.DELETE("/api/realms/{realm}/sessions/{id}", {
        params: { path: { realm, id } },
      });
      if (problem !== undefined) return failure(problem);
    } catch {
      return unreachable();
    }
    await load(0);
    return { ok: true, value: null };
  };

  return {
    sessions,
    total,
    loading,
    error,
    hasMore: sessions.length < total,
    loadMore: () => load(sessions.length),
    reload: () => load(0),
    revoke,
  };
}
