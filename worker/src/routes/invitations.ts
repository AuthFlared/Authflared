import { z } from "@hono/zod-openapi";
import { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../app";
import { hashPassword } from "../lib/password";
import { INVITATION_TTL_SECONDS } from "../lib/service";
import { requireService } from "../middleware/require-service";
import { UserExistsError } from "../repositories/users";
import type { Realm } from "../schemas/realm";
import { errorPage, invitationDonePage, invitePage } from "../views/pages";
import { renderPage } from "../views/respond";
import { brandingOf } from "../views/realm-branding";

// Invitations: how someone who has never signed in gets their first password.
//   POST /realms/{realm}/invitations     a trusted application (a service client holding users:invite) asks for an invitation
//   GET  /realms/{realm}/invite/{token}  the page the person opens from the email the application sent them
//   POST /realms/{realm}/invite/{token}  sets the password and activates the account
// The application, not Authflared, emails the link, so the address is only ever "verified" by someone who received it.
// An invitation never touches a person who is active, disabled, or has signed in before: those users get no link.
// Plain Hono rather than OpenAPI routes, like the other machine and browser endpoints.

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };

const InviteBody = z
  .object({
    email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
    displayName: z.string().trim().min(1).max(100).optional(),
    continueUrl: z.string().max(2048).optional(),
  })
  .strict();

export const invitationRoutes = new Hono<AppEnv>();

invitationRoutes.post("/realms/:realm/invitations", requireService("users:invite"), async (c) => {
  const realm = c.var.realm;
  const bad = (message: string) => c.json({ error: "invalid_request", error_description: message }, 400, NO_STORE);

  let input: z.infer<typeof InviteBody>;
  try {
    const parsed = InviteBody.safeParse(await c.req.json());
    if (!parsed.success)
      return bad("Send a JSON object with a valid email (and optionally displayName and continueUrl).");
    input = parsed.data;
  } catch {
    return bad("The request body must be JSON.");
  }

  // The person is only ever sent to an application registered in this realm, never an arbitrary address.
  let continueUrl: string | null = null;
  if (input.continueUrl) {
    let origin: string;
    try {
      origin = new URL(input.continueUrl).origin;
    } catch {
      return bad("continueUrl is not a valid URL.");
    }
    if (!(await c.var.repositories.clients.redirectOrigins()).has(origin))
      return bad("continueUrl must belong to an application registered in this realm.");
    continueUrl = input.continueUrl;
  }

  let found = await c.var.repositories.users.findForLogin(input.email);
  if (!found) {
    try {
      await c.var.repositories.users.create({ email: input.email, displayName: input.displayName, status: "invited" });
    } catch (error) {
      if (!(error instanceof UserExistsError)) throw error; // lost a race with another request: use the one that won
    }
    found = await c.var.repositories.users.findForLogin(input.email);
  }
  const user = found?.user;
  if (!user) return c.json({ error: "server_error", error_description: "Could not create the user." }, 500, NO_STORE);

  if (user.status === "disabled")
    return c.json({ error: "user_disabled", error_description: "This user is disabled." }, 409, NO_STORE);
  // Only a person who has never signed in can be given a link. Anyone else already has a way in, and a link must never be a way to take their account over.
  if (user.status !== "invited" || user.lastActiveAt !== null)
    return c.json({ userId: user.id, status: user.status, inviteUrl: null, expiresAt: null }, 200, NO_STORE);

  const { token, expiresAt } = await c.var.repositories.invitations.issue(
    { userId: user.id, clientRef: c.var.serviceClient.id, continueUrl },
    INVITATION_TTL_SECONDS,
  );
  const inviteUrl = `${new URL(c.req.url).origin}/realms/${realm.name}/invite/${token}`;
  return c.json(
    { userId: user.id, status: user.status, inviteUrl, expiresAt: new Date(expiresAt * 1000).toISOString() },
    200,
    NO_STORE,
  );
});

const stop = (c: Context<AppEnv>, realm: Realm, title: string, message: string, status: 400 | 403 = 400) =>
  renderPage(c, errorPage({ title, message }), brandingOf(realm), { status });

const GONE = [
  "Link no longer valid",
  "This invitation link has expired or was already used. Ask for a new invitation.",
] as const;

/** The invitation for this token, if it can still be used: live, and its user is still someone an invitation applies to. */
async function usable(c: Context<AppEnv>, token: string) {
  const invitation = await c.var.repositories.invitations.find(token);
  if (!invitation) return null;
  const user = await c.var.repositories.users.get(invitation.userId);
  if (!user || user.status !== "invited" || user.lastActiveAt !== null) return null;
  return { invitation, user };
}

invitationRoutes.get("/realms/:realm/invite/:token", async (c) => {
  const realm = c.var.realm;
  if (realm.status !== "active") return stop(c, realm, "Unavailable", "This realm is currently disabled.", 403);
  const found = await usable(c, c.req.param("token"));
  if (!found) return stop(c, realm, ...GONE);
  const origin = found.invitation.continueUrl ? new URL(found.invitation.continueUrl).origin : undefined;
  return renderPage(
    c,
    invitePage({ action: c.req.path, email: found.user.email, minLength: realm.passwordMinLength }),
    brandingOf(realm),
    { formTargets: origin ? [origin] : undefined },
  );
});

invitationRoutes.post("/realms/:realm/invite/:token", async (c) => {
  const realm = c.var.realm;
  const token = c.req.param("token");
  if (realm.status !== "active") return stop(c, realm, "Unavailable", "This realm is currently disabled.", 403);

  // A form post from another origin is a forgery attempt, whatever it carries.
  const origin = c.req.header("origin");
  if (origin && origin !== new URL(c.req.url).origin) return stop(c, realm, ...GONE);

  const found = await usable(c, token);
  if (!found) return stop(c, realm, ...GONE);
  const targets = found.invitation.continueUrl ? [new URL(found.invitation.continueUrl).origin] : undefined;
  const again = (error: string) =>
    renderPage(
      c,
      invitePage({ action: c.req.path, email: found.user.email, minLength: realm.passwordMinLength, error }),
      brandingOf(realm),
      { status: 400, formTargets: targets },
    );

  const form = await c.req.parseBody();
  const password = typeof form.password === "string" ? form.password : "";
  const confirm = typeof form.confirm === "string" ? form.confirm : "";
  if (password.length < realm.passwordMinLength) return again(`Use at least ${realm.passwordMinLength} characters.`);
  if (password.length > 1024) return again("That password is too long.");
  if (password !== confirm) return again("The two passwords don't match.");

  const hash = await hashPassword(password);
  // Spend the link first: only the one request that wins it may set a password. A wrong-format password above never burns it.
  if (!(await c.var.repositories.invitations.consume(token))) return stop(c, realm, ...GONE);
  if (!(await c.var.repositories.users.activateWithPassword(found.user.id, hash))) return stop(c, realm, ...GONE);

  if (found.invitation.continueUrl) {
    c.header("Cache-Control", "no-store");
    return c.redirect(found.invitation.continueUrl, 302);
  }
  return renderPage(c, invitationDonePage(), brandingOf(realm));
});
