import type { Context } from "hono";
import { createApp } from "../app";
import type { AppEnv } from "../app";
import {
  createClientRoute,
  deleteClientRoute,
  getClientRoute,
  getClientServiceScopesRoute,
  getClientSummaryRoute,
  listClientsRoute,
  listServiceAccountsRoute,
  rotateClientSecretRoute,
  setClientServiceScopesRoute,
  updateClientRoute,
} from "../contract/clients";
import { MACHINE_GRANTABLE_SERVICE_SCOPES } from "../domain/admin";
import { clientRuleIssues, isServiceClient, withDefaults } from "../domain/client-rules";
import { allowedScopeNames } from "../lib/service";
import type { Client } from "../schemas/client";
import { validationError } from "../lib/errors";
import { ClientExistsError, NoSecretError } from "../repositories/clients";

// Every handler here reads c.var.repositories.clients, which withRealmScope bound to the realm in the URL. Nothing in this
// file talks to the database or takes a realm id from the request body. The OpenAPI contract is in contract/clients.ts.
const clientNotFound = (id: string) => ({
  error: { code: "client_not_found" as const, message: `Client "${id}" does not exist in this realm.` },
});
const exists = (clientId: string) => ({
  error: {
    code: "client_exists" as const,
    message: `A client with the ID "${clientId}" already exists in this realm.`,
  },
});

/**
 * What a machine admin may rotate or re-scope: a service client that holds nothing beyond what a machine could grant (only
 * permissions:read, no roles). Rotating returns the new secret, so allowing it for a client an administrator gave more would let
 * CI act as that client.
 */
async function machineMayManage(c: Context<AppEnv>, client: Client): Promise<boolean> {
  if (!isServiceClient(client)) return false;
  const held = await c.var.repositories.clients.serviceScopes(client.id);
  if (held.some((scope) => !MACHINE_GRANTABLE_SERVICE_SCOPES.includes(scope))) return false;
  return (await c.var.repositories.roles.rolesOfClient(client.id)).length === 0;
}
const machineForbidden = (what: string) => ({
  error: { code: "forbidden" as const, message: `A machine caller may only ${what}.` },
});

export const clientRoutes = createApp()
  .openapi(listClientsRoute, async (c) => c.json(await c.var.repositories.clients.list(c.req.valid("query")), 200))
  .openapi(listServiceAccountsRoute, async (c) => {
    const { accounts, total } = await c.var.repositories.clients.listServiceAccounts(c.req.valid("query"));
    const roles = await c.var.repositories.roles.rolesOfClients(accounts.map(({ client }) => client.id));
    return c.json(
      {
        serviceAccounts: accounts.map((account) => ({
          ...account,
          roles: (roles.get(account.client.id) ?? []).map(({ id, name }) => ({ id, name })),
        })),
        total,
      },
      200,
    );
  })
  // Registered before /{id} so "summary" is never read as a client id.
  .openapi(getClientSummaryRoute, async (c) =>
    c.json(await c.var.repositories.clients.summary(c.req.valid("query").kind), 200),
  )
  .openapi(createClientRoute, async (c) => {
    const input = c.req.valid("json");
    const resolved = { ...input, ...withDefaults(input) };
    const issues = clientRuleIssues({ type: input.type ?? "confidential", ...resolved });
    if (issues.length > 0) return c.json(validationError(issues), 422);
    if (c.var.machineAdmin && !isServiceClient({ type: input.type ?? "confidential", grantTypes: resolved.grantTypes }))
      return c.json(machineForbidden("create service clients (confidential, client_credentials only)"), 403);
    try {
      return c.json(await c.var.repositories.clients.create(resolved), 201);
    } catch (error) {
      if (error instanceof ClientExistsError) return c.json(exists(error.message), 409);
      throw error;
    }
  })
  .openapi(getClientRoute, async (c) => {
    const { id } = c.req.valid("param");
    const client = await c.var.repositories.clients.get(id);
    return client ? c.json(client, 200) : c.json(clientNotFound(id), 404);
  })
  .openapi(updateClientRoute, async (c) => {
    const { id } = c.req.valid("param");
    const patch = c.req.valid("json");
    const current = await c.var.repositories.clients.get(id);
    if (!current) return c.json(clientNotFound(id), 404);
    // The rules look at the whole client, so check what it would look like with the patch applied.
    const issues = clientRuleIssues({
      type: current.type,
      redirectUris: patch.redirectUris ?? current.redirectUris,
      grantTypes: patch.grantTypes ?? current.grantTypes,
      requirePkce: patch.requirePkce ?? current.requirePkce,
    });
    if (issues.length > 0) return c.json(validationError(issues), 422);
    const updated = await c.var.repositories.clients.update(id, patch);
    return updated ? c.json(updated, 200) : c.json(clientNotFound(id), 404);
  })
  .openapi(rotateClientSecretRoute, async (c) => {
    const { id } = c.req.valid("param");
    if (c.var.machineAdmin) {
      const target = await c.var.repositories.clients.get(id);
      if (target && !(await machineMayManage(c, target)))
        return c.json(machineForbidden("rotate the secret of a service client it is allowed to manage"), 403);
    }
    try {
      const rotated = await c.var.repositories.clients.rotateSecret(id);
      return rotated ? c.json(rotated, 200) : c.json(clientNotFound(id), 404);
    } catch (error) {
      if (error instanceof NoSecretError)
        return c.json(validationError([{ path: "type", message: "Public clients do not have a secret." }]), 422);
      throw error;
    }
  })
  .openapi(deleteClientRoute, async (c) => {
    const { id } = c.req.valid("param");
    return (await c.var.repositories.clients.delete(id)) ? c.body(null, 204) : c.json(clientNotFound(id), 404);
  })
  .openapi(getClientServiceScopesRoute, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await c.var.repositories.clients.get(id))) return c.json(clientNotFound(id), 404);
    return c.json({ scopes: await c.var.repositories.clients.serviceScopes(id) }, 200);
  })
  .openapi(setClientServiceScopesRoute, async (c) => {
    const { id } = c.req.valid("param");
    const client = await c.var.repositories.clients.get(id);
    if (!client) return c.json(clientNotFound(id), 404);
    const { scopes } = c.req.valid("json");
    const machine = Boolean(c.var.machineAdmin);
    if (machine) {
      // CI may only manage service clients that hold nothing an administrator added; it never overrides that.
      if (!(await machineMayManage(c, client)))
        return c.json(machineForbidden("manage service clients it is allowed to manage"), 403);
    }
    if (client.type !== "confidential" || !client.grantTypes.includes("client_credentials"))
      return c.json(
        validationError([
          { path: "scopes", message: "Only a confidential client that uses client_credentials has service scopes." },
        ]),
        422,
      );
    const grantable = machine ? MACHINE_GRANTABLE_SERVICE_SCOPES : allowedScopeNames(c.var.realm.name);
    const unknown = scopes.filter((scope) => !grantable.includes(scope));
    if (unknown.length > 0) {
      const problem = validationError([
        { path: "scopes", message: `Not an allowed scope here: ${unknown.join(", ")}.` },
      ]);
      return machine ? c.json(problem, 403) : c.json(problem, 422);
    }
    await c.var.repositories.clients.setServiceScopes(id, scopes);
    return c.json({ scopes: await c.var.repositories.clients.serviceScopes(id) }, 200);
  });
