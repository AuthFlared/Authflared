import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { call, failure, unreachable, type ApiResult } from "@/api/result";
import type { components } from "@/api/schema";

export type Client = components["schemas"]["Client"];
export type ClientSummary = components["schemas"]["ClientSummary"];
export type CreateClientInput = components["schemas"]["CreateClient"];
export type UpdateClientInput = components["schemas"]["UpdateClient"];
export type ClientWithSecret = components["schemas"]["ClientWithSecret"];
export type ClientFilter = { search: string; protocol?: Client["protocol"] };

export const PAGE_SIZE = 25;

/** Counts for a realm's clients. Lives in the app shell so the sidebar badge and the Clients page agree. */
export function useClientSummary(realm: string | undefined) {
  const [summary, setSummary] = useState<ClientSummary | null>(null);
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    if (!realm) {
      setSummary(null);
      return;
    }
    const result = await call(() => api.GET("/api/realms/{realm}/clients/summary", { params: { path: { realm } } }));
    // Ignore answers that arrive after the realm changed or a newer request started.
    if (request === latest.current) setSummary(result.ok ? result.value : null);
  }, [realm]);

  useEffect(() => {
    setSummary(null);
    void refresh();
  }, [refresh]);
  return { summary, refresh };
}

/** The newest few clients, for the Overview. */
export function useRecentClients(realm: string, count: number) {
  const [clients, setClients] = useState<Client[]>([]);
  useEffect(() => {
    let cancelled = false;
    setClients([]);
    void call(() =>
      api.GET("/api/realms/{realm}/clients", { params: { path: { realm }, query: { limit: count, offset: 0 } } }),
    ).then((result) => {
      if (!cancelled && result.ok) setClients(result.value.clients);
    });
    return () => {
      cancelled = true;
    };
  }, [realm, count]);
  return clients;
}

/**
 * A realm's clients, filtered and paged on the server. Every call is made for one realm, so switching realms starts
 * from an empty list. `onChanged` runs after every successful change so the counts elsewhere refresh too.
 */
export function useClients(realm: string, filter: ClientFilter, onChanged: () => void) {
  const [clients, setClients] = useState<Client[]>([]);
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
        api.GET("/api/realms/{realm}/clients", {
          params: {
            path: { realm },
            query: { search: filter.search || undefined, protocol: filter.protocol, limit: PAGE_SIZE, offset },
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
      setClients((current) => (offset === 0 ? result.value.clients : [...current, ...result.value.clients]));
    },
    [realm, filter.search, filter.protocol],
  );

  useEffect(() => {
    setClients([]);
    setTotal(0);
    void load(0);
  }, [load]);

  const changed = async <T>(result: ApiResult<T>): Promise<ApiResult<T>> => {
    if (result.ok) {
      await load(0);
      onChanged();
    }
    return result;
  };

  const path = { realm };
  const create = async (input: CreateClientInput): Promise<ApiResult<ClientWithSecret>> =>
    changed(await call(() => api.POST("/api/realms/{realm}/clients", { params: { path }, body: input })));
  const update = async (id: string, patch: UpdateClientInput): Promise<ApiResult<Client>> =>
    changed(
      await call(() =>
        api.PATCH("/api/realms/{realm}/clients/{id}", { params: { path: { ...path, id } }, body: patch }),
      ),
    );
  const rotateSecret = async (id: string): Promise<ApiResult<ClientWithSecret>> =>
    changed(
      await call(() =>
        api.POST("/api/realms/{realm}/clients/{id}/rotate-secret", { params: { path: { ...path, id } } }),
      ),
    );
  const remove = async (id: string): Promise<ApiResult<null>> => {
    // A 204 has no body, so success means "no error" rather than "has data".
    try {
      const { error: problem } = await api.DELETE("/api/realms/{realm}/clients/{id}", {
        params: { path: { ...path, id } },
      });
      if (problem !== undefined) return failure(problem);
    } catch {
      return unreachable();
    }
    return changed({ ok: true, value: null });
  };

  return {
    clients,
    total,
    loading,
    error,
    hasMore: clients.length < total,
    loadMore: () => load(clients.length),
    reload: () => load(0),
    create,
    update,
    rotateSecret,
    remove,
  };
}

/** Looks clients up by ID or name for the global search box. */
export async function searchClients(realm: string, search: string): Promise<Client[]> {
  const result = await call(() =>
    api.GET("/api/realms/{realm}/clients", { params: { path: { realm }, query: { search, limit: 4, offset: 0 } } }),
  );
  return result.ok ? result.value.clients : [];
}
