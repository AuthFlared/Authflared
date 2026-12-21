import { api } from "@/api/client";
import { call } from "@/api/result";
import type { Client } from "./useClients";

/** A service client: confidential, and the client_credentials grant is all it does. A machine, not an application people sign in to. */
export const isServiceClient = (client: Pick<Client, "type" | "grantTypes">) =>
  client.type === "confidential" && client.grantTypes.length === 1 && client.grantTypes[0] === "client_credentials";

/**
 * Whether a client can act as itself and so has service access to set: any confidential client with the client_credentials grant.
 * That includes an application people sign in to which also calls services as itself (like a Keycloak client with service
 * accounts on), not only a pure service client.
 */
export const hasServiceAccess = (client: Pick<Client, "type" | "grantTypes">) =>
  client.type === "confidential" && client.grantTypes.includes("client_credentials");

export type ServiceScope = { name: string; label: string; description: string };

const ADMIN_SCOPES: ServiceScope[] = [
  {
    name: "admin:service-clients",
    label: "Create and manage service clients (CI)",
    description:
      "Lets this client call the admin API to create service clients and rotate their secrets, in realms other than master. It cannot reach users, roles, realms or any client a person signs in to.",
  },
];

const SERVICE_SCOPES: ServiceScope[] = [
  {
    name: "permissions:read",
    label: "Read permissions",
    description: "Lets the client sign in for a token that carries its roles. Every Worker identity holds this.",
  },
  {
    name: "users:invite",
    label: "Invite users",
    description: "Lets the client send invitations to people in this realm.",
  },
  {
    name: "users:reset_password",
    label: "Start password resets",
    description: "Lets the client send a password reset email for a person in this realm.",
  },
];

/** The scopes a client of this realm may ever be allowed. The master realm has only the admin one; every other realm only service scopes. */
export const scopesFor = (realm: string): ServiceScope[] => (realm === "master" ? ADMIN_SCOPES : SERVICE_SCOPES);

export const serviceScopes = {
  get: (realm: string, id: string) =>
    call(() => api.GET("/api/realms/{realm}/clients/{id}/service-scopes", { params: { path: { realm, id } } })).then(
      (result) => (result.ok ? { ok: true as const, value: result.value.scopes } : result),
    ),
  set: (realm: string, id: string, scopes: string[]) =>
    call(() =>
      api.PUT("/api/realms/{realm}/clients/{id}/service-scopes", { params: { path: { realm, id } }, body: { scopes } }),
    ).then((result) => (result.ok ? { ok: true as const, value: result.value.scopes } : result)),
};
