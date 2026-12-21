import { createApp } from "../app";
import { getAuditSummaryRoute, listAuditEventsRoute } from "../contract/events";

// The audit log of one realm, read-only. Events are written by the sign-in and token endpoints and by the admin API
// itself (see lib/audit.ts and middleware/audit-admin.ts); there is deliberately no way to add, change or delete one here.
export const eventRoutes = createApp()
  .openapi(listAuditEventsRoute, async (c) => c.json(await c.var.repositories.audit.list(c.req.valid("query")), 200))
  .openapi(getAuditSummaryRoute, async (c) => c.json(await c.var.repositories.audit.summary(), 200));
