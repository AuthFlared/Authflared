import { api } from "@/api/client";
import { call, failure, unreachable, type ApiResult } from "@/api/result";
import type { Client, ClientWithSecret, CreateClientInput, UpdateClientInput } from "./useClients";

/**
 * The changes an administrator can make to a client, for one realm. Applications and service accounts are both clients, so
 * both pages use these. `onChanged` runs after every change that worked, before the result is returned.
 */
export function clientActions(realm: string, onChanged: () => Promise<void>) {
  const changed = async <T>(result: ApiResult<T>): Promise<ApiResult<T>> => {
    if (result.ok) await onChanged();
    return result;
  };
  const one = (id: string) => ({ params: { path: { realm, id } } });

  return {
    create: async (input: CreateClientInput): Promise<ApiResult<ClientWithSecret>> =>
      changed(await call(() => api.POST("/api/realms/{realm}/clients", { params: { path: { realm } }, body: input }))),
    update: async (id: string, patch: UpdateClientInput): Promise<ApiResult<Client>> =>
      changed(await call(() => api.PATCH("/api/realms/{realm}/clients/{id}", { ...one(id), body: patch }))),
    rotateSecret: async (id: string): Promise<ApiResult<ClientWithSecret>> =>
      changed(await call(() => api.POST("/api/realms/{realm}/clients/{id}/rotate-secret", one(id)))),
    remove: async (id: string): Promise<ApiResult<null>> => {
      // A 204 has no body, so success means "no error" rather than "has data".
      try {
        const { error: problem } = await api.DELETE("/api/realms/{realm}/clients/{id}", one(id));
        if (problem !== undefined) return failure(problem);
      } catch {
        return unreachable();
      }
      return changed({ ok: true, value: null });
    },
  };
}
