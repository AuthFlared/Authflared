import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { call } from "@/api/result";
import type { components } from "@/api/schema";
import { clientActions } from "@/features/clients/clientActions";
import { PAGE_SIZE } from "@/features/clients/useClients";

export type ServiceAccount = components["schemas"]["ServiceAccount"];

/** A realm's service accounts with what each may do, searched and paged on the server. */
export function useServiceAccounts(realm: string, search: string) {
  const [accounts, setAccounts] = useState<ServiceAccount[]>([]);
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
        api.GET("/api/realms/{realm}/service-accounts", {
          params: { path: { realm }, query: { search: search || undefined, limit: PAGE_SIZE, offset } },
        }),
      );
      if (request !== latest.current) return; // a newer request has started
      setLoading(false);
      if (!result.ok) return setError(result.message);
      setTotal(result.value.total);
      setAccounts((current) =>
        offset === 0 ? result.value.serviceAccounts : [...current, ...result.value.serviceAccounts],
      );
    },
    [realm, search],
  );

  useEffect(() => {
    setAccounts([]);
    setTotal(0);
    void load(0);
  }, [load]);

  const reload = () => load(0);
  return {
    accounts,
    total,
    loading,
    error,
    hasMore: accounts.length < total,
    loadMore: () => load(accounts.length),
    reload,
    ...clientActions(realm, reload),
  };
}
