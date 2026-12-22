import { createApp } from "./app";
import { registerDocs } from "./docs";
import { archiveAuditLogs } from "./lib/audit-archive";
import { rotateDueSigningKeys } from "./lib/key-rotation";
import { registerOpenApi } from "./openapi";
import { registerRoutes } from "./routes";

const app = createApp();

registerRoutes(app);
registerOpenApi(app);
registerDocs(app);

// Unknown API paths are a JSON 404, never the single-page app.
app.all("/api/*", (c) => c.json({ error: { code: "not_found", message: "No such API route." } }, 404));

// Anything not handled above falls through to the static frontend.
app.notFound((c) => c.env.ASSETS.fetch(c.req.raw));

// The Workers runtime calls `scheduled` for the Cron Trigger in wrangler.jsonc. It is attached to the app (rather than a new
// object) so tests can keep using `app.request`.
export default Object.assign(app, {
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(archiveAuditLogs(env));
    ctx.waitUntil(rotateDueSigningKeys(env));
  },
});
