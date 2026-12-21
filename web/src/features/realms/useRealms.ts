import { useCallback, useEffect, useState } from "react";
import { api } from "@/api/client";
import type { components } from "@/api/schema";
import { call, failure, unreachable, type ApiResult } from "@/api/result";
import { toRealm, type Realm } from "./realm";

export type CreateRealmInput = components["schemas"]["CreateRealm"];
export type UpdateRealmInput = components["schemas"]["UpdateRealm"];

const REALM_PAGE_SIZE = 200;

/** Realms from the API: load once, then keep the list in step with every create, update, and delete. */
export function useRealms() {
  const [realms, setRealms] = useState<Realm[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    // The API pages its answers. The app needs the whole list to resolve the selected realm, so read every page.
    const loaded: Realm[] = [];
    for (;;) {
      const result = await call(() =>
        api.GET("/api/realms", { params: { query: { limit: REALM_PAGE_SIZE, offset: loaded.length } } }),
      );
      if (!result.ok) return setError(result.message);
      loaded.push(...result.value.realms.map(toRealm));
      if (result.value.realms.length === 0 || loaded.length >= result.value.total) break;
    }
    setRealms(loaded);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async (input: CreateRealmInput): Promise<ApiResult<Realm>> => {
    const result = await call(() => api.POST("/api/realms", { body: input }));
    if (!result.ok) return result;
    const realm = toRealm(result.value);
    setRealms((current) => [...(current ?? []), realm]);
    return { ok: true, value: realm };
  };

  const update = async (name: string, patch: UpdateRealmInput): Promise<ApiResult<Realm>> => {
    const result = await call(() => api.PATCH("/api/realms/{name}", { params: { path: { name } }, body: patch }));
    if (!result.ok) return result;
    const realm = toRealm(result.value);
    setRealms((current) => (current ?? []).map((item) => (item.id === name ? realm : item)));
    return { ok: true, value: realm };
  };

  const remove = async (name: string): Promise<ApiResult<null>> => {
    // A 204 has no body, so success means "no error" rather than "has data".
    try {
      const { error } = await api.DELETE("/api/realms/{name}", { params: { path: { name } } });
      if (error !== undefined) return failure(error);
    } catch {
      return unreachable();
    }
    setRealms((current) => (current ?? []).filter((item) => item.id !== name));
    return { ok: true, value: null };
  };

  return { realms, error, reload: load, create, update, remove };
}
