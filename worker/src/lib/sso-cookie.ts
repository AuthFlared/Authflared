import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Realm } from "../schemas/realm";

/** The single sign-on cookie: one per realm, so signing in to one realm never signs you in to another. */
const SSO_COOKIE = "af_sso";

// The path covers every /realms/{realm}/... page (authorize and logout both need it) and nothing of any other realm.
const path = (realm: Realm) => `/realms/${realm.name}`;
const isSecure = (c: Context) => new URL(c.req.url).protocol === "https:";

export const getSsoToken = (c: Context) => getCookie(c, SSO_COOKIE) ?? null;

/**
 * HttpOnly so scripts cannot read it. SameSite=Lax keeps it out of cross-site subrequests and form posts, but still sends it
 * when an application redirects the browser to /authorize, which is a top-level GET and the whole point of single sign-on.
 */
export const setSsoCookie = (c: Context, realm: Realm, token: string) =>
  setCookie(c, SSO_COOKIE, token, {
    path: path(realm),
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecure(c),
    maxAge: realm.sessionMaxLifetime,
  });

export const clearSsoCookie = (c: Context, realm: Realm) => deleteCookie(c, SSO_COOKIE, { path: path(realm) });
