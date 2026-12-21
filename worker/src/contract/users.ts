import { createRoute, z } from "@hono/zod-openapi";
import { conflictResponse, notFoundResponse, validationResponse } from "../schemas/error";
import {
  CreateUserSchema,
  SetPasswordSchema,
  UpdateUserSchema,
  UserListQuerySchema,
  UserListSchema,
  UserSchema,
  UserSummarySchema,
} from "../schemas/user";
import { adminResponses, json, realmParams, resourceParams } from "./common";

// The OpenAPI contract for a realm's users. Handlers live in routes/users.ts.
const tags = ["Users"];
const userParams = resourceParams;
const base = "/api/realms/{realm}/users";

export const listUsersRoute = createRoute({
  method: "get",
  path: base,
  operationId: "listUsers",
  tags,
  summary: "List users in a realm",
  request: { params: realmParams, query: UserListQuerySchema },
  responses: {
    ...adminResponses,
    200: { description: "Users, newest first.", ...json(UserListSchema) },
    404: notFoundResponse,
  },
});

export const getUserSummaryRoute = createRoute({
  method: "get",
  path: `${base}/summary`,
  operationId: "getUserSummary",
  tags,
  summary: "Count users by status",
  request: { params: realmParams },
  responses: {
    ...adminResponses,
    200: { description: "Counts for the whole realm.", ...json(UserSummarySchema) },
    404: notFoundResponse,
  },
});

export const createUserRoute = createRoute({
  method: "post",
  path: base,
  operationId: "createUser",
  tags,
  summary: "Create a user",
  description: "Creates the user in the realm from the URL. The email must be unique within that realm.",
  request: { params: realmParams, body: { required: true, ...json(CreateUserSchema) } },
  responses: {
    ...adminResponses,
    201: { description: "The created user.", ...json(UserSchema) },
    404: notFoundResponse,
    409: conflictResponse,
    422: validationResponse,
  },
});

export const getUserRoute = createRoute({
  method: "get",
  path: `${base}/{id}`,
  operationId: "getUser",
  tags,
  summary: "Get a user",
  request: { params: userParams },
  responses: {
    ...adminResponses,
    200: { description: "The user.", ...json(UserSchema) },
    404: notFoundResponse,
  },
});

export const updateUserRoute = createRoute({
  method: "patch",
  path: `${base}/{id}`,
  operationId: "updateUser",
  tags,
  summary: "Update a user",
  description: "Changes only the fields you send.",
  request: { params: userParams, body: { required: true, ...json(UpdateUserSchema) } },
  responses: {
    ...adminResponses,
    200: { description: "The updated user.", ...json(UserSchema) },
    404: notFoundResponse,
    409: conflictResponse,
    422: validationResponse,
  },
});

export const resetUserMfaRoute = createRoute({
  method: "post",
  path: `${base}/{id}/reset-mfa`,
  operationId: "resetUserMfa",
  tags,
  summary: "Reset a user's MFA enrollment",
  description:
    "Removes the user's authenticator and recovery codes. If the realm requires MFA, the user must enroll again at their next sign-in. Use this when someone has lost their device and their recovery codes.",
  request: { params: userParams },
  responses: {
    ...adminResponses,
    200: { description: "The user, no longer enrolled.", ...json(UserSchema) },
    404: notFoundResponse,
  },
});

export const setUserPasswordRoute = createRoute({
  method: "post",
  path: `${base}/{id}/password`,
  operationId: "setUserPassword",
  tags,
  summary: "Set a user's password",
  description:
    "Replaces the password and clears any sign-in lockout. The password must be at least the realm's minimum length. It is stored only as a salted hash.",
  request: { params: userParams, body: { required: true, ...json(SetPasswordSchema) } },
  responses: {
    ...adminResponses,
    204: { description: "The password was set." },
    404: notFoundResponse,
    422: validationResponse,
  },
});

export const deleteUserRoute = createRoute({
  method: "delete",
  path: `${base}/{id}`,
  operationId: "deleteUser",
  tags,
  summary: "Delete a user",
  request: { params: userParams },
  responses: {
    ...adminResponses,
    204: { description: "Deleted." },
    404: notFoundResponse,
    409: conflictResponse,
  },
});
