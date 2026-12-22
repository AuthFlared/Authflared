import { z } from "@hono/zod-openapi";
import { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../app";
import { ADMIN_CLIENT_ID, MIN_ADMIN_PASSWORD_LENGTH } from "../domain/admin";
import { hashPassword } from "../lib/password";
import { isCrossOrigin } from "../lib/same-origin";
import { errorPage, setupDonePage, setupPage } from "../views/pages";
import { brandingOf } from "../views/realm-branding";
import { renderPage } from "../views/respond";

// First-run setup: whoever deployed Authflared opens the link the deployment printed and becomes the first administrator.
//   GET  /realms/master/setup/{token}  asks for an email and a password
//   POST /realms/master/setup/{token}  creates the administrator and the admin console's own client
// Links are only ever written by someone with access to the database (scripts/setup-link.mjs), so this gives nobody a power they
// did not have. It stops working for good once the master realm has any user.

const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const setupRoutes = new Hono<AppEnv>();

const stop = (c: Context<AppEnv>, title: string, message: string, status: 400 | 503 = 400) =>
  renderPage(c, errorPage({ title, message }), brandingOf(c.var.realm), { status });

const gone = (c: Context<AppEnv>) =>
  stop(
    c,
    "Setup link no longer valid",
    "It has expired, was already used, or was replaced by a newer one. If there is no administrator yet, deploy again to get a new link.",
  );

/** Why this request cannot set anything up, or null if it can. */
async function refusal(c: Context<AppEnv>, token: string): Promise<Response | null> {
  if (!(await c.var.repositories.setupLinks.isLive(token))) return gone(c);
  if ((await c.var.repositories.users.summary()).total > 0) return gone(c);
  // Without it nobody could sign in afterwards, so say so now, while the link still works.
  if (!c.var.signingSecret)
    return stop(
      c,
      "One secret is missing",
      "Add a secret named SIGNING_KEY_SECRET, with at least 32 random characters, to this Worker in the Cloudflare dashboard. Then open this link again.",
      503,
    );
  return null;
}

setupRoutes.get("/realms/master/setup/:token", async (c) => {
  const refused = await refusal(c, c.req.param("token"));
  if (refused) return refused;
  return renderPage(
    c,
    setupPage({ action: c.req.path, minLength: MIN_ADMIN_PASSWORD_LENGTH }),
    brandingOf(c.var.realm),
  );
});

setupRoutes.post("/realms/master/setup/:token", async (c) => {
  const token = c.req.param("token");
  if (isCrossOrigin(c)) return gone(c);
  const refused = await refusal(c, token);
  if (refused) return refused;

  const form = await c.req.parseBody();
  const text = (name: string) => (typeof form[name] === "string" ? form[name] : "");
  const [password, confirm] = [text("password"), text("confirm")];
  const again = (error: string) =>
    renderPage(
      c,
      setupPage({
        action: c.req.path,
        minLength: MIN_ADMIN_PASSWORD_LENGTH,
        email: text("email").slice(0, 254),
        error,
      }),
      brandingOf(c.var.realm),
      { status: 400 },
    );
  const email = Email.safeParse(text("email"));
  if (!email.success) return again("Enter a valid email address.");
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH)
    return again(`Use at least ${MIN_ADMIN_PASSWORD_LENGTH} characters.`);
  if (password.length > 1024) return again("That password is too long.");
  if (password !== confirm) return again("The two passwords don't match.");

  const { clients, setupLinks, users } = c.var.repositories;
  const hash = await hashPassword(password);
  // Spend the link first: of any number of requests at once, only the one that wins it creates an administrator.
  if (!(await setupLinks.consume(token))) return gone(c);

  // The console signs in like any other application, from the address this page was opened at.
  const redirectUris = [`${new URL(c.req.url).origin}/admin/callback`];
  const existing = await clients.findByClientId(ADMIN_CLIENT_ID);
  if (existing) await clients.update(existing.id, { redirectUris, status: "enabled" });
  else
    await clients.create({
      clientId: ADMIN_CLIENT_ID,
      name: "Admin console",
      description: "The Authflared admin console",
      type: "public",
      redirectUris,
      grantTypes: ["authorization_code", "refresh_token"],
      requirePkce: true,
    });
  const admin = await users.create({ email: email.data, displayName: "Administrator", status: "invited" });
  await users.activateWithPassword(admin.id, hash);
  await c.var.record({
    category: "admin",
    type: "setup.complete",
    outcome: "success",
    actorId: admin.id,
    actorEmail: admin.email,
    targetType: "user",
    targetId: admin.id,
    targetLabel: admin.email,
  });
  return renderPage(c, setupDonePage({ email: admin.email }), brandingOf(c.var.realm));
});
