import { createRoute } from "@hono/zod-openapi";
import { UserSchema } from "../schemas/user";
import { json, unauthorizedResponse } from "./common";

export const getMeRoute = createRoute({
  method: "get",
  path: "/",
  operationId: "getMe",
  tags: ["System"],
  summary: "Get the signed-in administrator",
  responses: {
    200: { description: "The administrator the access token belongs to.", ...json(UserSchema) },
    401: unauthorizedResponse,
  },
});
