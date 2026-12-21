import { createRoute } from "@hono/zod-openapi";
import { conflictResponse, ErrorSchema, notFoundResponse, validationResponse } from "../schemas/error";
import {
  CreateRealmDomainSchema,
  DiscoverRequestSchema,
  DiscoverResultSchema,
  RealmDomainListQuerySchema,
  RealmDomainListSchema,
  RealmDomainSchema,
} from "../schemas/realm-domain";
import { adminResponses, json, realmParams, resourceParams } from "./common";

// The OpenAPI contract for identifier-first sign-in: a realm's email domains (admin) and the public lookup from an email to its
// realm. Handlers live in routes/realm-domains.ts.
const tags = ["Realm domains"];
const base = "/api/realms/{realm}/domains";

export const listRealmDomainsRoute = createRoute({
  method: "get",
  path: base,
  operationId: "listRealmDomains",
  tags,
  summary: "List a realm's email domains",
  request: { params: realmParams, query: RealmDomainListQuerySchema },
  responses: {
    ...adminResponses,
    200: { description: "Domains, newest first.", ...json(RealmDomainListSchema) },
    404: notFoundResponse,
  },
});

export const createRealmDomainRoute = createRoute({
  method: "post",
  path: base,
  operationId: "createRealmDomain",
  tags,
  summary: "Add an email domain to a realm",
  description:
    "From now on, POST /discover sends everyone whose email ends in @<domain> to this realm. A domain belongs to one realm only. " +
    "Only administrators can add domains, so a domain is trusted as soon as it is added.",
  request: { params: realmParams, body: { required: true, ...json(CreateRealmDomainSchema) } },
  responses: {
    ...adminResponses,
    201: { description: "The domain.", ...json(RealmDomainSchema) },
    404: notFoundResponse,
    409: conflictResponse,
  },
});

export const deleteRealmDomainRoute = createRoute({
  method: "delete",
  path: `${base}/{id}`,
  operationId: "deleteRealmDomain",
  tags,
  summary: "Remove an email domain from a realm",
  description: "Discovery stops answering for the domain. Nobody is signed out and no account changes.",
  request: { params: resourceParams },
  responses: {
    ...adminResponses,
    204: { description: "Removed." },
    404: notFoundResponse,
  },
});

export const discoverRealmRoute = createRoute({
  method: "post",
  path: "/discover",
  operationId: "discoverRealm",
  tags,
  summary: "Find the realm for an email address",
  description:
    "Identifier-first sign-in: an app asks for the email first, then sends the person to the realm that owns its domain. " +
    "Answers only for a domain an administrator added to an active realm. Rate limited per client IP.",
  security: [],
  request: { body: { required: true, ...json(DiscoverRequestSchema) } },
  responses: {
    200: { description: "The realm to sign in to.", ...json(DiscoverResultSchema) },
    404: { description: "No realm owns this email's domain.", ...json(ErrorSchema) },
    422: validationResponse,
    429: { description: "Too many lookups from this address; try again in a minute.", ...json(ErrorSchema) },
  },
});
