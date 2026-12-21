import { useCallback, useEffect, useState } from "react";
import { api } from "@/api/client";
import { call, failure, unreachable, type ApiResult } from "@/api/result";
import type { components } from "@/api/schema";

export type Role = components["schemas"]["Role"];
export type CreateRoleInput = components["schemas"]["CreateRole"];
export type UpdateRoleInput = components["schemas"]["UpdateRole"];

export const PAGE_SIZE = 25;
const MAX_ROLES = 1000;

/** Runs a call that answers 204 with no body: success means "no error" rather than "has data". */
async function noContent(request: () => Promise<{ error?: unknown }>): Promise<ApiResult<null>> {
  try {
    const { error } = await request();
    return error === undefined ? { ok: true, value: null } : failure(error);
  } catch {
    return unreachable();
  }
}

/** Every role in a realm, for a picker. The list is paged by the API, so this reads page after page. */
export async function fetchAllRoles(realm: string): Promise<ApiResult<Role[]>> {
  const roles: Role[] = [];
  while (roles.length < MAX_ROLES) {
    const page = await call(() =>
      api.GET("/api/realms/{realm}/roles", {
        params: { path: { realm }, query: { limit: 200, offset: roles.length } },
      }),
    );
    if (!page.ok) return page;
    roles.push(...page.value.roles);
    if (roles.length >= page.value.total || page.value.roles.length === 0) break;
  }
  return { ok: true, value: roles };
}

/** A realm's roles, paged on the server. */
export function useRoles(realm: string) {
  const [roles, setRoles] = useState<Role[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(
    async (offset: number) => {
      setLoading(true);
      const result = await call(() =>
        api.GET("/api/realms/{realm}/roles", {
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
      setRoles((current) => (offset === 0 ? result.value.roles : [...current, ...result.value.roles]));
    },
    [realm],
  );

  useEffect(() => {
    setRoles([]);
    setTotal(0);
    void load(0);
  }, [load]);

  const path = { realm };
  const create = async (input: CreateRoleInput): Promise<ApiResult<Role>> => {
    const result = await call(() => api.POST("/api/realms/{realm}/roles", { params: { path }, body: input }));
    if (result.ok) await load(0);
    return result;
  };
  const update = async (id: string, patch: UpdateRoleInput): Promise<ApiResult<Role>> => {
    const result = await call(() =>
      api.PATCH("/api/realms/{realm}/roles/{id}", { params: { path: { ...path, id } }, body: patch }),
    );
    if (result.ok) await load(0);
    return result;
  };
  const remove = async (id: string): Promise<ApiResult<null>> => {
    const result = await noContent(() =>
      api.DELETE("/api/realms/{realm}/roles/{id}", { params: { path: { ...path, id } } }),
    );
    if (result.ok) await load(0);
    return result;
  };

  return {
    roles,
    total,
    loading,
    error,
    hasMore: roles.length < total,
    loadMore: () => load(roles.length),
    reload: () => load(0),
    create,
    update,
    remove,
  };
}

/** Giving a role to a person, or taking it away. Used only by a role's People tab on the Roles page. */
export const userRoles = {
  assign: (realm: string, userId: string, roleId: string) =>
    noContent(() =>
      api.PUT("/api/realms/{realm}/users/{id}/roles/{roleId}", { params: { path: { realm, id: userId, roleId } } }),
    ),
  unassign: (realm: string, userId: string, roleId: string) =>
    noContent(() =>
      api.DELETE("/api/realms/{realm}/users/{id}/roles/{roleId}", {
        params: { path: { realm, id: userId, roleId } },
      }),
    ),
};

/** Which roles a client requires. An empty list means everyone in the realm may use it. */
export const clientRoles = {
  get: (realm: string, clientId: string) =>
    call(() => api.GET("/api/realms/{realm}/clients/{id}/roles", { params: { path: { realm, id: clientId } } })).then(
      (result) => (result.ok ? { ok: true as const, value: result.value.roles } : result),
    ),
  set: (realm: string, clientId: string, roleIds: string[]) =>
    call(() =>
      api.PUT("/api/realms/{realm}/clients/{id}/roles", {
        params: { path: { realm, id: clientId } },
        body: { roleIds },
      }),
    ).then((result) => (result.ok ? { ok: true as const, value: result.value.roles } : result)),
};

/**
 * The roles a SERVICE client holds: what its own client_credentials token carries in `roles`. Not `clientRoles` above, which is who may sign in to an application.
 */
export const serviceClientRoles = {
  get: (realm: string, clientId: string) =>
    call(() =>
      api.GET("/api/realms/{realm}/clients/{id}/service-roles", { params: { path: { realm, id: clientId } } }),
    ).then((result) => (result.ok ? { ok: true as const, value: result.value.roles } : result)),
  set: (realm: string, clientId: string, roleIds: string[]) =>
    call(() =>
      api.PUT("/api/realms/{realm}/clients/{id}/service-roles", {
        params: { path: { realm, id: clientId } },
        body: { roleIds },
      }),
    ).then((result) => (result.ok ? { ok: true as const, value: result.value.roles } : result)),
};

/** Every person who holds a role, as user ids. Paged by the API, so this reads page after page. */
export async function fetchAllMemberIds(realm: string, roleId: string): Promise<ApiResult<string[]>> {
  const ids: string[] = [];
  for (;;) {
    const page = await call(() =>
      api.GET("/api/realms/{realm}/roles/{id}/members", {
        params: { path: { realm, id: roleId }, query: { limit: 200, offset: ids.length } },
      }),
    );
    if (!page.ok) return page;
    ids.push(...page.value.userIds);
    if (ids.length >= page.value.total || page.value.userIds.length === 0) return { ok: true, value: ids };
  }
}

/** What a role may do: permission strings a service defines and checks. */
export const rolePermissions = {
  get: (realm: string, roleId: string) =>
    call(() => api.GET("/api/realms/{realm}/roles/{id}/permissions", { params: { path: { realm, id: roleId } } })).then(
      (result) => (result.ok ? { ok: true as const, value: result.value.permissions } : result),
    ),
  set: (realm: string, roleId: string, permissions: string[]) =>
    call(() =>
      api.PUT("/api/realms/{realm}/roles/{id}/permissions", {
        params: { path: { realm, id: roleId } },
        body: { permissions },
      }),
    ).then((result) => (result.ok ? { ok: true as const, value: result.value.permissions } : result)),
};

export const MAX_ROLE_PERMISSIONS = 200;
const PERMISSION = /^(\*|[a-z0-9][a-z0-9._:*/-]*)$/;
/** The same rule the API enforces, so a mistake shows up before saving. Returns a message, or "" when it is fine. */
export const permissionProblem = (value: string) =>
  value.length > 128
    ? "A permission can be at most 128 characters."
    : PERMISSION.test(value)
      ? ""
      : "Use lowercase letters, numbers and . _ : * / -, starting with a letter or number, or just * for everything.";
