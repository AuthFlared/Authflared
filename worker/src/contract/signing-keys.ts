import { createRoute } from "@hono/zod-openapi";
import { conflictResponse, notFoundResponse, unavailableResponse } from "../schemas/error";
import { SigningKeyListQuerySchema, SigningKeyListSchema, SigningKeySchema } from "../schemas/signing-key";
import { adminResponses, json, realmParams } from "./common";

// The OpenAPI contract for a realm's token-signing keys. Handlers live in routes/signing-keys.ts.
const tags = ["Signing keys"];
const base = "/api/realms/{realm}/signing-keys";

export const listSigningKeysRoute = createRoute({
  method: "get",
  path: base,
  operationId: "listSigningKeys",
  tags,
  summary: "List a realm's signing keys",
  description: "Every key the realm publishes. Empty until the realm first needs one. Private keys are never returned.",
  request: { params: realmParams, query: SigningKeyListQuerySchema },
  responses: {
    ...adminResponses,
    200: { description: "Published keys.", ...json(SigningKeyListSchema) },
    404: notFoundResponse,
  },
});

export const rotateSigningKeyRoute = createRoute({
  method: "post",
  path: `${base}/rotate`,
  operationId: "rotateSigningKey",
  tags,
  summary: "Rotate the signing key",
  description:
    "Publishes a new key now, signs with it after 10 minutes, and removes the old one 25 hours after that. Nothing stops working in between, as long as applications read keys from the JWKS.",
  request: { params: realmParams },
  responses: {
    ...adminResponses,
    201: { description: "The new key, waiting.", ...json(SigningKeySchema) },
    404: notFoundResponse,
    409: { ...conflictResponse, description: "A new key is already waiting to take over." },
    503: unavailableResponse,
  },
});

export const replaceSigningKeysRoute = createRoute({
  method: "post",
  path: `${base}/replace`,
  operationId: "replaceSigningKeys",
  tags,
  summary: "Replace the signing keys now",
  description:
    "For a leaked key. Deletes every key of the realm and signs with a new one at once. All access tokens and ID tokens already issued stop working; refresh tokens keep working.",
  request: { params: realmParams },
  responses: {
    ...adminResponses,
    201: { description: "The new key, signing.", ...json(SigningKeySchema) },
    404: notFoundResponse,
    503: unavailableResponse,
  },
});
