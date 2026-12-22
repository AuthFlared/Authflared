import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { randomToken } from "../lib/secret";
import { contentSecurityPolicy, layout } from "./layout";
import type { SafeHtml } from "./html";
import { errorPage } from "./pages";
import { imageOrigins, type Branding } from "./theme";

/** Renders a hosted page with the security headers every sign-in page needs. */
export function renderPage(c: Context, page: { title: string; content: SafeHtml; css?: string }, branding: Branding, options: { status?: ContentfulStatusCode; formTargets?: string[] } = {}) {
  const nonce = randomToken(16);
  return c.html(layout({ title: page.title, branding, nonce, content: page.content, css: page.css }), options.status ?? 200, {
    "Content-Security-Policy": contentSecurityPolicy(nonce, options.formTargets, imageOrigins(branding)),
    "Cache-Control": "no-store",
    Pragma: "no-cache",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",            // clickjacking: nobody may frame a sign-in page
    // Not "no-referrer": under that policy browsers send `Origin: null` on form posts, which would make the
    // same-origin check on the sign-in POST reject every real sign-in. "same-origin" still sends nothing to other sites.
    "Referrer-Policy": "same-origin",
  });
}

/** The page for a caller over a rate limit. It says nothing about any account. */
export function renderTooManyRequests(c: Context, branding: Branding) {
  c.header("Retry-After", "60");
  return renderPage(c, errorPage({ title: "Too many requests", message: "Please wait a minute and try again." }), branding, { status: 429 });
}
