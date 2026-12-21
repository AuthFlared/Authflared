import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { call, failure, unreachable, type ApiResult } from "@/api/result";
import type { components } from "@/api/schema";

export type User = components["schemas"]["User"];
export type UserSummary = components["schemas"]["UserSummary"];
export type CreateUserInput = components["schemas"]["CreateUser"];
export type UpdateUserInput = components["schemas"]["UpdateUser"];
export type UserFilter = { search: string; status?: User["status"] };

export const PAGE_SIZE = 25;

/** Counts for a realm's users. Used by the Overview and, inside useUsers, by the Users page. */
export function useUserSummary(realm: string) {
  const [summary, setSummary] = useState<UserSummary | null>(null);
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    const result = await call(() => api.GET("/api/realms/{realm}/users/summary", { params: { path: { realm } } }));
    // Ignore answers that arrive after the realm changed or a newer request started.
    if (request === latest.current) setSummary(result.ok ? result.value : null);
  }, [realm]);

  useEffect(() => {
    setSummary(null);
    void refresh();
  }, [refresh]);
  return { summary, refresh };
}

/**
 * A realm's users, filtered and paged on the server. Every call is made for one realm, so switching realms
 * starts from an empty list rather than showing the previous realm's people.
 */
export function useUsers(realm: string, filter: UserFilter) {
  const [users, setUsers] = useState<User[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { summary, refresh: refreshSummary } = useUserSummary(realm);
  const latest = useRef(0);

  const load = useCallback(
    async (offset: number) => {
      const request = ++latest.current;
      setLoading(true);
      setError(null);
      const result = await call(() =>
        api.GET("/api/realms/{realm}/users", {
          params: {
            path: { realm },
            query: { search: filter.search || undefined, status: filter.status, limit: PAGE_SIZE, offset },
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
      setUsers((current) => (offset === 0 ? result.value.users : [...current, ...result.value.users]));
    },
    [realm, filter.search, filter.status],
  );

  useEffect(() => {
    setUsers([]);
    setTotal(0);
    void load(0);
  }, [load]);

  /** Reloads the first page and the counts after a change, so filters and totals stay truthful. */
  const refresh = useCallback(async () => {
    await Promise.all([load(0), refreshSummary()]);
  }, [load, refreshSummary]);

  const path = { realm };
  const create = async (input: CreateUserInput): Promise<ApiResult<User>> => {
    const result = await call(() => api.POST("/api/realms/{realm}/users", { params: { path }, body: input }));
    if (result.ok) await refresh();
    return result;
  };
  const update = async (id: string, patch: UpdateUserInput): Promise<ApiResult<User>> => {
    const result = await call(() =>
      api.PATCH("/api/realms/{realm}/users/{id}", { params: { path: { ...path, id } }, body: patch }),
    );
    if (result.ok) await refresh();
    return result;
  };
  const resetMfa = async (id: string): Promise<ApiResult<User>> => {
    const result = await call(() =>
      api.POST("/api/realms/{realm}/users/{id}/reset-mfa", { params: { path: { ...path, id } } }),
    );
    if (result.ok) await refresh();
    return result;
  };
  // Both of these answer 204 with no body, so success means "no error" rather than "has data".
  const setPassword = async (id: string, password: string): Promise<ApiResult<null>> => {
    try {
      const { error: problem } = await api.POST("/api/realms/{realm}/users/{id}/password", {
        params: { path: { ...path, id } },
        body: { password },
      });
      if (problem !== undefined) return failure(problem);
    } catch {
      return unreachable();
    }
    await refresh();
    return { ok: true, value: null };
  };
  const remove = async (id: string): Promise<ApiResult<null>> => {
    try {
      const { error: problem } = await api.DELETE("/api/realms/{realm}/users/{id}", {
        params: { path: { ...path, id } },
      });
      if (problem !== undefined) return failure(problem);
    } catch {
      return unreachable();
    }
    await refresh();
    return { ok: true, value: null };
  };

  return {
    users,
    total,
    summary,
    loading,
    error,
    hasMore: users.length < total,
    loadMore: () => load(users.length),
    reload: () => load(0),
    create,
    update,
    resetMfa,
    setPassword,
    remove,
  };
}

/** Looks users up by name or email for the global search box. Returns nothing for an empty query. */
export async function searchUsers(realm: string, search: string): Promise<User[]> {
  const result = await call(() =>
    api.GET("/api/realms/{realm}/users", { params: { path: { realm }, query: { search, limit: 4, offset: 0 } } }),
  );
  return result.ok ? result.value.users : [];
}

/** One page of a realm's users, for a picker that pages through them. */
export async function listUsersPage(
  realm: string,
  search: string,
  offset: number,
  limit = PAGE_SIZE,
): Promise<ApiResult<{ users: User[]; total: number }>> {
  return call(() =>
    api.GET("/api/realms/{realm}/users", {
      params: { path: { realm }, query: { search: search || undefined, limit, offset } },
    }),
  );
}

export const getUser = (realm: string, id: string): Promise<ApiResult<User>> =>
  call(() => api.GET("/api/realms/{realm}/users/{id}", { params: { path: { realm, id } } }));
