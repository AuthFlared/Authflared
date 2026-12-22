import { createRoute } from "@hono/zod-openapi";
import {
  ClientListQuerySchema,
  ClientListSchema,
  ClientSchema,
  ClientSummaryQuerySchema,
  ClientSummarySchema,
  ClientWithSecretSchema,
  CreateClientSchema,
  ServiceAccountListQuerySchema,
  ServiceAccountListSchema,
  ServiceScopesSchema,
  UpdateClientSchema,
} from "../schemas/client";
import { conflictResponse, forbiddenResponse, notFoundResponse, validationResponse } from "../schemas/error";
import { adminResponses, json, realmParams, resourceParams } from "./common";

// The OpenAPI contract for a realm's clients. Handlers live in routes/clients.ts.
const tags = ["Clients"];
const clientParams = resourceParams;
const base = "/api/realms/{realm}/clients";

export const listClientsRoute = createRoute({
  method: "get",
  path: base,
  operationId: "listClients",
  tags,
  summary: "List clients in a realm",
  request: { params: realmParams, query: ClientListQuerySchema },
  responses: {
    ...adminResponses,
    200: { description: "Clients, newest first.", ...json(ClientListSchema) },
    404: notFoundResponse,
  },
});

export const getClientSummaryRoute = createRoute({
  method: "get",
  path: `${base}/summary`,
  operationId: "getClientSummary",
  tags,
  summary: "Count clients",
  request: { params: realmParams, query: ClientSummaryQuerySchema },
  responses: {
    ...adminResponses,
    200: { description: "Counts for the whole realm.", ...json(ClientSummarySchema) },
    404: notFoundResponse,
  },
});

export const listServiceAccountsRoute = createRoute({
  method: "get",
  path: "/api/realms/{realm}/service-accounts",
  operationId: "listServiceAccounts",
  tags,
  summary: "List service accounts in a realm",
  description:
    "The clients that are machines (confidential, `client_credentials` only), with what each may do. They are ordinary clients: create, change, rotate and delete them through the client endpoints.",
  request: { params: realmParams, query: ServiceAccountListQuerySchema },
  responses: {
    ...adminResponses,
    200: { description: "Service accounts, newest first.", ...json(ServiceAccountListSchema) },
    404: notFoundResponse,
  },
});

export const createClientRoute = createRoute({
  method: "post",
  path: base,
  operationId: "createClient",
  tags,
  summary: "Register a client",
  description:
    "Confidential clients get a secret, returned once in this response and stored only as a hash. Public clients have none.",
  request: { params: realmParams, body: { required: true, ...json(CreateClientSchema) } },
  responses: {
    ...adminResponses,
    403: forbiddenResponse,
    201: { description: "The client, and its secret if it has one.", ...json(ClientWithSecretSchema) },
    404: notFoundResponse,
    409: conflictResponse,
    422: validationResponse,
  },
});

export const getClientRoute = createRoute({
  method: "get",
  path: `${base}/{id}`,
  operationId: "getClient",
  tags,
  summary: "Get a client",
  request: { params: clientParams },
  responses: {
    ...adminResponses,
    200: { description: "The client. The secret is never included.", ...json(ClientSchema) },
    404: notFoundResponse,
  },
});

export const updateClientRoute = createRoute({
  method: "patch",
  path: `${base}/{id}`,
  operationId: "updateClient",
  tags,
  summary: "Update a client",
  description: "Changes only the fields you send. The client ID, protocol, and type are fixed at creation.",
  request: { params: clientParams, body: { required: true, ...json(UpdateClientSchema) } },
  responses: {
    ...adminResponses,
    200: { description: "The updated client.", ...json(ClientSchema) },
    404: notFoundResponse,
    422: validationResponse,
  },
});

export const rotateClientSecretRoute = createRoute({
  method: "post",
  path: `${base}/{id}/rotate-secret`,
  operationId: "rotateClientSecret",
  tags,
  summary: "Rotate a client's secret",
  description: "Generates a new secret and invalidates the old one immediately. The new secret is returned once.",
  request: { params: clientParams },
  responses: {
    ...adminResponses,
    403: forbiddenResponse,
    200: { description: "The client and its new secret.", ...json(ClientWithSecretSchema) },
    404: notFoundResponse,
    422: validationResponse,
  },
});

export const deleteClientRoute = createRoute({
  method: "delete",
  path: `${base}/{id}`,
  operationId: "deleteClient",
  tags,
  summary: "Delete a client",
  request: { params: clientParams },
  responses: {
    ...adminResponses,
    204: { description: "Deleted." },
    404: notFoundResponse,
  },
});

export const getClientServiceScopesRoute = createRoute({
  method: "get",
  path: `${base}/{id}/service-scopes`,
  operationId: "getClientServiceScopes",
  tags,
  summary: "What a service client may ask for",
  request: { params: clientParams },
  responses: {
    ...adminResponses,
    200: { description: "The allow-list.", ...json(ServiceScopesSchema) },
    404: notFoundResponse,
  },
});

export const setClientServiceScopesRoute = createRoute({
  method: "put",
  path: `${base}/{id}/service-scopes`,
  operationId: "setClientServiceScopes",
  tags,
  summary: "Set what a service client may ask for",
  description:
    "Replaces the whole list. Only for confidential clients that use the client_credentials grant. A machine caller (CI) may only manage service clients and may only grant permissions:read.",
  request: { params: clientParams, body: { required: true, ...json(ServiceScopesSchema) } },
  responses: {
    ...adminResponses,
    200: { description: "The allow-list now in force.", ...json(ServiceScopesSchema) },
    403: forbiddenResponse,
    404: notFoundResponse,
    422: validationResponse,
  },
});
