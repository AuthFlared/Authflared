import { createRoute, z } from "@hono/zod-openapi";
import { conflictResponse, notFoundResponse, validationResponse } from "../schemas/error";
import {
  CreateRealmSchema,
  RealmListQuerySchema,
  RealmListSchema,
  RealmNameSchema,
  RealmSchema,
  UpdateRealmSchema,
} from "../schemas/realm";
import { adminResponses, json } from "./common";

// The OpenAPI contract for realms. Handlers live in routes/realms.ts.
const tags = ["Realms"];
const params = z.object({ name: RealmNameSchema.openapi({ param: { name: "name", in: "path" } }) });

export const listRealmsRoute = createRoute({
  method: "get",
  path: "/",
  operationId: "listRealms",
  tags,
  summary: "List realms",
  request: { query: RealmListQuerySchema },
  responses: {
    ...adminResponses,
    200: { description: "Realms, oldest first.", ...json(RealmListSchema) },
  },
});

export const createRealmRoute = createRoute({
  method: "post",
  path: "/",
  operationId: "createRealm",
  tags,
  summary: "Create a realm",
  request: { body: { required: true, ...json(CreateRealmSchema) } },
  responses: {
    ...adminResponses,
    201: { description: "The created realm.", ...json(RealmSchema) },
    409: conflictResponse,
    422: validationResponse,
  },
});

export const getRealmRoute = createRoute({
  method: "get",
  path: "/{name}",
  operationId: "getRealm",
  tags,
  summary: "Get a realm",
  request: { params },
  responses: {
    ...adminResponses,
    200: { description: "The realm.", ...json(RealmSchema) },
    404: notFoundResponse,
  },
});

export const updateRealmRoute = createRoute({
  method: "patch",
  path: "/{name}",
  operationId: "updateRealm",
  tags,
  summary: "Update a realm",
  description: "Changes only the fields you send. The realm name is immutable.",
  request: { params, body: { required: true, ...json(UpdateRealmSchema) } },
  responses: {
    ...adminResponses,
    200: { description: "The updated realm.", ...json(RealmSchema) },
    404: notFoundResponse,
    409: conflictResponse,
    422: validationResponse,
  },
});

export const deleteRealmRoute = createRoute({
  method: "delete",
  path: "/{name}",
  operationId: "deleteRealm",
  tags,
  summary: "Delete a realm",
  description: "Permanently deletes the realm. This cannot be undone.",
  request: { params },
  responses: {
    ...adminResponses,
    204: { description: "Deleted." },
    404: notFoundResponse,
    409: conflictResponse,
  },
});
