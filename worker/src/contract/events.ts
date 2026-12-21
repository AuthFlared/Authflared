import { createRoute, z } from "@hono/zod-openapi";
import { AuditEventListQuerySchema, AuditEventListSchema, AuditSummarySchema } from "../schemas/audit";
import { notFoundResponse } from "../schemas/error";
import { adminResponses, json, realmParams } from "./common";

// The OpenAPI contract for a realm's audit log: read-only, there is no route to add, change or delete an event.
const tags = ["Audit log"];
const base = "/api/realms/{realm}/events";

export const listAuditEventsRoute = createRoute({
  method: "get",
  path: base,
  operationId: "listAuditEvents",
  tags,
  summary: "List audit events in a realm",
  description:
    "Newest first. Sign-ins, token activity and logouts (`authentication`) and changes made through the admin API (`admin`), with the IP address, country and user agent they came from. Events are kept for 90 days.",
  request: { params: realmParams, query: AuditEventListQuerySchema },
  responses: {
    ...adminResponses,
    200: { description: "A page of events.", ...json(AuditEventListSchema) },
    404: notFoundResponse,
  },
});

export const getAuditSummaryRoute = createRoute({
  method: "get",
  path: `${base}/summary`,
  operationId: "getAuditSummary",
  tags,
  summary: "Count audit events in the last 24 hours",
  request: { params: realmParams },
  responses: {
    ...adminResponses,
    200: { description: "Counts for the last 24 hours.", ...json(AuditSummarySchema) },
    404: notFoundResponse,
  },
});
