import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { call, type ApiResult } from "@/api/result";
import type { components } from "@/api/schema";

export type SigningKey = components["schemas"]["SigningKey"];
export const PAGE_SIZE = 25;

/** The keys a realm publishes, and the two ways to change them. */
export function useSigningKeys(realm: string) {
  const [keys, setKeys] = useState<SigningKey[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const latest = useRef(0);

  const load = useCallback(
    async (offset: number) => {
      const request = ++latest.current;
      setLoading(true);
      const result = await call(() =>
        api.GET("/api/realms/{realm}/signing-keys", {
          params: { path: { realm }, query: { limit: PAGE_SIZE, offset } },
        }),
      );
      if (request !== latest.current) return; // a newer request has started
      setLoading(false);
      if (!result.ok) return setError(result.message);
      setError("");
      setTotal(result.value.total);
      setKeys((current) => (offset === 0 ? result.value.signingKeys : [...current, ...result.value.signingKeys]));
    },
    [realm],
  );

  useEffect(() => {
    setKeys([]);
    setTotal(0);
    void load(0);
  }, [load]);

  // Whatever the answer, the list may have changed (someone else may have rotated), so it is read again.
  const change = async (action: "rotate" | "replace"): Promise<ApiResult<SigningKey>> => {
    const result = await call(() =>
      action === "rotate"
        ? api.POST("/api/realms/{realm}/signing-keys/rotate", { params: { path: { realm } } })
        : api.POST("/api/realms/{realm}/signing-keys/replace", { params: { path: { realm } } }),
    );
    await load(0);
    return result;
  };

  return {
    keys,
    loading,
    error,
    hasMore: keys.length < total,
    loadMore: () => load(keys.length),
    reload: () => load(0),
    rotate: () => change("rotate"),
    replace: () => change("replace"),
  };
}
