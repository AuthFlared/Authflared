import { createRoute, z } from "@hono/zod-openapi";
import { notFoundResponse, validationResponse } from "../schemas/error";
import { json, realmParams } from "./common";

const DiscoverySchema = z
  .object({
    issuer: z.url().openapi({ example: "https://auth.example.com/realms/acme-production" }),
    authorization_endpoint: z.url(),
    token_endpoint: z.url(),
    userinfo_endpoint: z.url(),
    jwks_uri: z.url(),
    revocation_endpoint: z.url(),
    end_session_endpoint: z.url(),
    introspection_endpoint: z.url(),
    introspection_endpoint_auth_methods_supported: z.array(z.string()),
    response_types_supported: z.array(z.string()),
    grant_types_supported: z.array(z.string()),
    subject_types_supported: z.array(z.string()),
    id_token_signing_alg_values_supported: z.array(z.string()),
    token_endpoint_auth_methods_supported: z.array(z.string()),
    code_challenge_methods_supported: z.array(z.string()),
    claims_parameter_supported: z.boolean(),
    request_parameter_supported: z.boolean(),
    request_uri_parameter_supported: z.boolean(),
    scopes_supported: z.array(z.string()),
    acr_values_supported: z.array(z.string()),
    claims_supported: z.array(z.string()),
  })
  .openapi("OpenIdConfiguration");

export const getOpenIdConfigurationRoute = createRoute({
  method: "get",
  path: "/realms/{realm}/.well-known/openid-configuration",
  operationId: "getOpenIdConfiguration",
  tags: ["OpenID Connect"],
  summary: "OpenID Connect discovery document for a realm",
  description: "The issuer is this server's origin plus `/realms/{realm}`. A disabled realm has no discovery document.",
  security: [],
  request: { params: realmParams },
  responses: {
    200: { description: "Discovery metadata.", ...json(DiscoverySchema) },
    404: notFoundResponse,
    422: validationResponse,
  },
});
