import { createRoute } from "@hono/zod-openapi";
import { conflictResponse, notFoundResponse, validationResponse } from "../schemas/error";
import {
  CreateIdentityProviderSchema,
  IdentityProviderListQuerySchema,
  IdentityProviderListSchema,
  IdentityProviderSchema,
  UpdateIdentityProviderSchema,
} from "../schemas/identity-provider";
import { ErrorSchema } from "../schemas/error";
import { adminResponses, json, realmParams, resourceParams } from "./common";

// The OpenAPI contract for identity providers: external OpenID Connect providers people can sign in with. Handlers live in
// routes/identity-providers.ts. The client secret is accepted on create and update and is never returned.
const tags = ["Identity providers"];
const base = "/api/realms/{realm}/identity-providers";

const unavailableResponse = {
  description:
    "Identity providers cannot be used here (the master realm), or the Worker has no secret to seal client secrets with.",
  ...json(ErrorSchema),
};

export const listIdentityProvidersRoute = createRoute({
  method: "get",
  path: base,
  operationId: "listIdentityProviders",
  tags,
  summary: "List identity providers in a realm",
  request: { params: realmParams, query: IdentityProviderListQuerySchema },
  responses: {
    ...adminResponses,
    200: { description: "Identity providers, newest first.", ...json(IdentityProviderListSchema) },
    404: notFoundResponse,
  },
});

export const createIdentityProviderRoute = createRoute({
  method: "post",
  path: base,
  operationId: "createIdentityProvider",
  tags,
  summary: "Add an identity provider",
  description:
    "Registers an OpenID Connect provider. Register the returned `redirectUri` with the provider before people try to sign in.",
  request: { params: realmParams, body: { required: true, ...json(CreateIdentityProviderSchema) } },
  responses: {
    ...adminResponses,
    201: { description: "The identity provider.", ...json(IdentityProviderSchema) },
    404: notFoundResponse,
    409: conflictResponse,
    503: unavailableResponse,
  },
});

export const getIdentityProviderRoute = createRoute({
  method: "get",
  path: `${base}/{id}`,
  operationId: "getIdentityProvider",
  tags,
  summary: "Get an identity provider",
  request: { params: resourceParams },
  responses: {
    ...adminResponses,
    200: { description: "The identity provider.", ...json(IdentityProviderSchema) },
    404: notFoundResponse,
  },
});

export const updateIdentityProviderRoute = createRoute({
  method: "patch",
  path: `${base}/{id}`,
  operationId: "updateIdentityProvider",
  tags,
  summary: "Update an identity provider",
  description: "Changing the issuer or client id needs the client secret in the same request.",
  request: { params: resourceParams, body: { required: true, ...json(UpdateIdentityProviderSchema) } },
  responses: {
    ...adminResponses,
    200: { description: "The identity provider.", ...json(IdentityProviderSchema) },
    404: notFoundResponse,
    422: validationResponse,
    503: unavailableResponse,
  },
});

export const deleteIdentityProviderRoute = createRoute({
  method: "delete",
  path: `${base}/{id}`,
  operationId: "deleteIdentityProvider",
  tags,
  summary: "Delete an identity provider",
  description:
    "Removes the links from its accounts to people. Nobody is deleted; people with a password can still sign in.",
  request: { params: resourceParams },
  responses: {
    ...adminResponses,
    204: { description: "Deleted." },
    404: notFoundResponse,
  },
});
