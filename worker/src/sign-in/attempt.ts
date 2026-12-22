import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppEnv } from "../app";
import { isCrossOrigin } from "../lib/same-origin";
import type { LoginSession } from "../repositories/login-sessions";
import type { Client } from "../schemas/client";
import type { Realm } from "../schemas/realm";

// One attempt to sign in: the application's request, kept on the server, and the cookie that ties it to this browser.

const COOKIE = "af_login";
const COOKIE_SECONDS = 10 * 60;

export function cookiePath(realm: Realm) {
  return `/realms/${realm.name}/oauth`;
}

/**
 * The cookie and the hidden form field must match on the way back. A page on another site can make the browser send the
 * cookie but cannot read it, so it cannot forge a matching field.
 */
export const setAttemptCookie = (c: Context<AppEnv>, token: string) =>
  setCookie(c, COOKIE, token, {
    path: cookiePath(c.var.realm),
    httpOnly: true,
    sameSite: "Lax",
    secure: new URL(c.req.url).protocol === "https:",
    maxAge: COOKIE_SECONDS,
  });

export const attemptCookie = (c: Context<AppEnv>) => getCookie(c, COOKIE);

/** Ends the attempt on the server and in the browser: one request, one sign-in. */
export async function endAttempt(c: Context<AppEnv>, token: string) {
  await c.var.repositories.sessions.delete(token);
  deleteCookie(c, COOKIE, { path: cookiePath(c.var.realm) });
}

export type Attempt = { token: string; session: LoginSession; client: Client; form: Record<string, unknown> };

/** The attempt a sign-in form post belongs to, or why it cannot be trusted. Every such form goes through these checks. */
export async function readAttempt(c: Context<AppEnv>): Promise<Attempt | { refused: string }> {
  if (isCrossOrigin(c)) return { refused: "cross_origin" };
  const form = await c.req.parseBody();
  const token = typeof form.session === "string" ? form.session : "";
  if (!token || token !== attemptCookie(c)) return { refused: "session_mismatch" };
  const session = await c.var.repositories.sessions.find(token);
  if (!session) return { refused: "session_expired" };
  const client = await c.var.repositories.clients.get(session.clientRef);
  if (!client || client.status !== "enabled") return { refused: "client_unavailable" };
  return { token, session, client, form };
}
