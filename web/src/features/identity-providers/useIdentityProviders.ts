import { useCallback, useEffect, useState } from "react";
import { api } from "@/api/client";
import { call, failure, unreachable, type ApiResult } from "@/api/result";
import type { components } from "@/api/schema";

export type IdentityProvider = components["schemas"]["IdentityProvider"];
export type CreateIdentityProviderInput = components["schemas"]["CreateIdentityProvider"];
export type UpdateIdentityProviderInput = components["schemas"]["UpdateIdentityProvider"];

export const PAGE_SIZE = 25;

/** A realm's identity providers, paged on the server. The client secret is write-only: the API only says whether one is set. */
export function useIdentityProviders(realm: string) {
  const [providers, setProviders] = useState<IdentityProvider[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(
    async (offset: number) => {
      setLoading(true);
      const result = await call(() =>
        api.GET("/api/realms/{realm}/identity-providers", {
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
      setProviders((current) => (offset === 0 ? result.value.providers : [...current, ...result.value.providers]));
    },
    [realm],
  );

  useEffect(() => {
    setProviders([]);
    setTotal(0);
    void load(0);
  }, [load]);

  const path = { realm };
  const create = async (input: CreateIdentityProviderInput): Promise<ApiResult<IdentityProvider>> => {
    const result = await call(() =>
      api.POST("/api/realms/{realm}/identity-providers", { params: { path }, body: input }),
    );
    if (result.ok) await load(0);
    return result;
  };
  const update = async (id: string, patch: UpdateIdentityProviderInput): Promise<ApiResult<IdentityProvider>> => {
    const result = await call(() =>
      api.PATCH("/api/realms/{realm}/identity-providers/{id}", { params: { path: { ...path, id } }, body: patch }),
    );
    if (result.ok) await load(0);
    return result;
  };
  const remove = async (id: string): Promise<ApiResult<null>> => {
    try {
      const { error: failed } = await api.DELETE("/api/realms/{realm}/identity-providers/{id}", {
        params: { path: { ...path, id } },
      });
      if (failed !== undefined) return failure(failed);
    } catch {
      return unreachable();
    }
    await load(0);
    return { ok: true, value: null };
  };

  return {
    providers,
    total,
    loading,
    error,
    hasMore: providers.length < total,
    loadMore: () => load(providers.length),
    reload: () => load(0),
    create,
    update,
    remove,
  };
}
