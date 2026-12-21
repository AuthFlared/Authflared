import { createApp } from "../app";
import { listSessionsRoute, revokeSessionRoute } from "../contract/sessions";
import type { Session } from "../schemas/session";

// Every handler here reads repositories bound to the realm in the URL by withRealmScope. The OpenAPI contract is in
// contract/sessions.ts.
export const sessionRoutes = createApp()
  .openapi(listSessionsRoute, async (c) => {
    const { sessions, total } = await c.var.repositories.ssoSessions.listActive(
      c.var.realm.sessionIdleTimeout,
      c.req.valid("query"),
    );
    const people = new Map(
      (await c.var.repositories.users.getMany([...new Set(sessions.map((s) => s.userId))])).map((u) => [u.id, u]),
    );
    const rows: Session[] = sessions.map((s) => ({
      ...s,
      email: people.get(s.userId)?.email ?? "",
      displayName: people.get(s.userId)?.displayName ?? "",
    }));
    return c.json({ sessions: rows, total }, 200);
  })
  .openapi(revokeSessionRoute, async (c) => {
    const { id } = c.req.valid("param");
    return (await c.var.repositories.ssoSessions.revoke(id))
      ? c.body(null, 204)
      : c.json(
          { error: { code: "session_not_found" as const, message: `Session "${id}" does not exist in this realm.` } },
          404,
        );
  });
