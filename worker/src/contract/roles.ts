import { createRoute, z } from "@hono/zod-openapi";
import { conflictResponse, notFoundResponse, validationResponse } from "../schemas/error";
import {
  CreateRoleSchema,
  RoleListQuerySchema,
  RoleListSchema,
  RoleMembersQuerySchema,
  RoleMembersSchema,
  RolePermissionsSchema,
  RoleSchema,
  RoleSetSchema,
  SetPermissionsSchema,
  SetRolesSchema,
  UpdateRoleSchema,
} from "../schemas/role";
import { adminResponses, json, realmParam, realmParams, resourceParams } from "./common";

// The OpenAPI contract for roles: the roles themselves, who holds them, and which applications require them. Handlers live in
// routes/roles.ts.
const tags = ["Roles"];
const base = "/api/realms/{realm}/roles";
const idParam = z.uuid().openapi({ param: { name: "id", in: "path" } });
const roleIdParam = z.uuid().openapi({ param: { name: "roleId", in: "path" } });
const userRoleParams = z.object({ realm: realmParam, id: idParam, roleId: roleIdParam });

export const listRolesRoute = createRoute({
  method: "get",
  path: base,
  operationId: "listRoles",
  tags,
  summary: "List roles in a realm",
  request: { params: realmParams, query: RoleListQuerySchema },
  responses: {
    ...adminResponses,
    200: { description: "Roles, newest first.", ...json(RoleListSchema) },
    404: notFoundResponse,
  },
});

export const createRoleRoute = createRoute({
  method: "post",
  path: base,
  operationId: "createRole",
  tags,
  summary: "Create a role",
  request: { params: realmParams, body: { required: true, ...json(CreateRoleSchema) } },
  responses: {
    ...adminResponses,
    201: { description: "The role.", ...json(RoleSchema) },
    404: notFoundResponse,
    409: conflictResponse,
  },
});

export const getRoleRoute = createRoute({
  method: "get",
  path: `${base}/{id}`,
  operationId: "getRole",
  tags,
  summary: "Get a role",
  request: { params: resourceParams },
  responses: {
    ...adminResponses,
    200: { description: "The role.", ...json(RoleSchema) },
    404: notFoundResponse,
  },
});

export const updateRoleRoute = createRoute({
  method: "patch",
  path: `${base}/{id}`,
  operationId: "updateRole",
  tags,
  summary: "Update a role",
  description: "Only the description can change. The name is fixed, because applications' rules refer to it.",
  request: { params: resourceParams, body: { required: true, ...json(UpdateRoleSchema) } },
  responses: {
    ...adminResponses,
    200: { description: "The updated role.", ...json(RoleSchema) },
    404: notFoundResponse,
  },
});

export const deleteRoleRoute = createRoute({
  method: "delete",
  path: `${base}/{id}`,
  operationId: "deleteRole",
  tags,
  summary: "Delete a role",
  description:
    "Removes the role from everyone who holds it. Refused with 409 while an application requires it, because deleting it would open that application to everyone: change the application's roles first.",
  request: { params: resourceParams },
  responses: {
    ...adminResponses,
    204: { description: "Deleted." },
    404: notFoundResponse,
    409: conflictResponse,
  },
});

export const listRoleMembersRoute = createRoute({
  method: "get",
  path: `${base}/{id}/members`,
  operationId: "listRoleMembers",
  tags,
  summary: "List the people who hold a role",
  request: { params: resourceParams, query: RoleMembersQuerySchema },
  responses: {
    ...adminResponses,
    200: { description: "User ids.", ...json(RoleMembersSchema) },
    404: notFoundResponse,
  },
});

export const getUserRolesRoute = createRoute({
  method: "get",
  path: "/api/realms/{realm}/users/{id}/roles",
  operationId: "getUserRoles",
  tags,
  summary: "List a person's roles",
  request: { params: resourceParams },
  responses: {
    ...adminResponses,
    200: { description: "The roles the person holds.", ...json(RoleSetSchema) },
    404: notFoundResponse,
  },
});

export const assignUserRoleRoute = createRoute({
  method: "put",
  path: "/api/realms/{realm}/users/{id}/roles/{roleId}",
  operationId: "assignUserRole",
  tags,
  summary: "Give a person a role",
  description: "Idempotent: giving a role the person already holds changes nothing.",
  request: { params: userRoleParams },
  responses: {
    ...adminResponses,
    204: { description: "The person holds the role." },
    404: notFoundResponse,
  },
});

export const removeUserRoleRoute = createRoute({
  method: "delete",
  path: "/api/realms/{realm}/users/{id}/roles/{roleId}",
  operationId: "removeUserRole",
  tags,
  summary: "Take a role from a person",
  description:
    "They lose access to applications that required it as soon as they next sign in or ask for a token. Tokens already issued stay valid until they expire.",
  request: { params: userRoleParams },
  responses: {
    ...adminResponses,
    204: { description: "The person no longer holds the role." },
    404: notFoundResponse,
  },
});

export const getClientRolesRoute = createRoute({
  method: "get",
  path: "/api/realms/{realm}/clients/{id}/roles",
  operationId: "getClientRoles",
  tags,
  summary: "The roles a client requires",
  description: "Empty means anyone who is active in the realm may use it.",
  request: { params: resourceParams },
  responses: {
    ...adminResponses,
    200: { description: "Required roles.", ...json(RoleSetSchema) },
    404: notFoundResponse,
  },
});

export const setClientRolesRoute = createRoute({
  method: "put",
  path: "/api/realms/{realm}/clients/{id}/roles",
  operationId: "setClientRoles",
  tags,
  summary: "Set the roles a client requires",
  description:
    "Replaces the whole list. A person needs at least one of these roles to sign in to the application, or to get a token for it. An empty list opens it to everyone in the realm.",
  request: { params: resourceParams, body: { required: true, ...json(SetRolesSchema) } },
  responses: {
    ...adminResponses,
    200: { description: "The roles now required.", ...json(RoleSetSchema) },
    404: notFoundResponse,
    422: validationResponse,
  },
});

export const getClientServiceRolesRoute = createRoute({
  method: "get",
  path: "/api/realms/{realm}/clients/{id}/service-roles",
  operationId: "getClientServiceRoles",
  tags,
  summary: "The roles a service client holds",
  description:
    "Not the roles a person needs to use the client (see /roles). These are the roles the client's own client_credentials token carries in its `roles` claim.",
  request: { params: resourceParams },
  responses: {
    ...adminResponses,
    200: { description: "Held roles.", ...json(RoleSetSchema) },
    404: notFoundResponse,
  },
});

export const setClientServiceRolesRoute = createRoute({
  method: "put",
  path: "/api/realms/{realm}/clients/{id}/service-roles",
  operationId: "setClientServiceRoles",
  tags,
  summary: "Set the roles a service client holds",
  description: "Replaces the whole list. Takes effect on the next token the client requests.",
  request: { params: resourceParams, body: { required: true, ...json(SetRolesSchema) } },
  responses: {
    ...adminResponses,
    200: { description: "The roles now held.", ...json(RoleSetSchema) },
    404: notFoundResponse,
    422: validationResponse,
  },
});

export const getRolePermissionsRoute = createRoute({
  method: "get",
  path: "/api/realms/{realm}/roles/{id}/permissions",
  operationId: "getRolePermissions",
  tags,
  summary: "What a role may do",
  request: { params: resourceParams },
  responses: {
    ...adminResponses,
    200: { description: "The role's permissions.", ...json(RolePermissionsSchema) },
    404: notFoundResponse,
  },
});

export const setRolePermissionsRoute = createRoute({
  method: "put",
  path: "/api/realms/{realm}/roles/{id}/permissions",
  operationId: "setRolePermissions",
  tags,
  summary: "Set what a role may do",
  description:
    "Replaces the whole list. People and service clients holding the role get these in the `permissions` claim of their next access token (and refresh).",
  request: { params: resourceParams, body: { required: true, ...json(SetPermissionsSchema) } },
  responses: {
    ...adminResponses,
    200: { description: "The permissions now granted.", ...json(RolePermissionsSchema) },
    404: notFoundResponse,
    422: validationResponse,
  },
});
