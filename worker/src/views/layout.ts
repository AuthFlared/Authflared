import { escapeHtml, html, raw, SafeHtml } from "./html";
import { FORCE_DARK_CSS, FORCE_LIGHT_CSS, SPLIT_CSS, STYLES } from "./styles";
import { accentCss, AUTHFLARED_MARK, safeHeroUrl, safeLogoUrl, type Branding } from "./theme";

/**
 * The head of the card: the realm's own logo if it has one, otherwise the Authflared mark, followed by the realm's name.
 * The images are decorative (the name is right beside them), so they have empty alt text.
 */
const brand = ({ displayName }: Branding, customLogo: string | null) => {
  const mark = customLogo
    ? html`<img class="brand-logo" src="${customLogo}" alt="" width="56" height="56" />`
    : html`<img class="brand-mark" src="${AUTHFLARED_MARK}" alt="" width="56" height="34" />`;
  return html`<div class="brand">${mark}<span class="brand-name">${displayName}</span></div>`;
};

/** "Secured by Authflared". When the realm shows its own logo up top, the Authflared mark moves here so it is still on the page. */
const footer = (customLogo: string | null) =>
  customLogo
    ? html`<p class="footer"><img class="footer-mark" src="${AUTHFLARED_MARK}" alt="" width="23" height="14" /><span>Secured by Authflared</span></p>`
    : html`<p class="footer">Secured by Authflared</p>`;

/** The hero panel of a split layout: the client's image (if any) under a dark scrim, with its headline and tagline. */
const hero = (branding: Branding) => {
  const image = safeHeroUrl(branding.heroImageUrl);
  // With no image the panel is a plain block of the accent color; the name is already in the form card, so it is not repeated.
  const headline = branding.heroHeadline || "";
  const tagline = branding.heroTagline || "";
  return html`<aside class="hero${image ? " has-image" : ""}">
      ${image ? html`<img class="hero-img" src="${image}" alt="" decoding="async" referrerpolicy="no-referrer" /><div class="hero-scrim"></div>` : ""}
      <div class="hero-text">
        ${headline ? html`<p class="hero-headline">${headline}</p>` : ""}
        ${tagline ? html`<p class="hero-tagline">${tagline}</p>` : ""}
      </div>
    </aside>`;
};

/**
 * Lets a page send one form, once. A second tap (or Enter and a tap) while a sign-in is redirecting starts a new navigation,
 * which cancels the redirect to the application and lands on "Sign-in expired", because the first post already used the
 * sign-in. Seen on Android: login 302, the app's callback cancelled, the same form posted again 1.2 s later. The button is
 * marked busy, not disabled: a disabled submitter would drop its name/value from the post. A page restored from the
 * back-forward cache can be used again.
 *
 * The CSP allows it by hash, not by the page nonce: Cloudflare's Web Analytics copies a page's script nonce onto the beacon
 * it injects, which would let that third-party script run on a sign-in page. A hash admits exactly this code and nothing else.
 */
export const SUBMIT_ONCE_JS = `(function(){var sent=false;document.addEventListener("submit",function(e){if(sent){e.preventDefault();return;}sent=true;if(e.submitter)e.submitter.setAttribute("aria-busy","true");},true);addEventListener("pageshow",function(e){if(!e.persisted)return;sent=false;var b=document.querySelectorAll("[aria-busy]");for(var i=0;i<b.length;i++)b[i].removeAttribute("aria-busy");});})();`;

/** sha256 of SUBMIT_ONCE_JS, base64 (checked by test/unit/views.test.ts). Change both together. */
export const SUBMIT_ONCE_SHA256 = "g+eH1FwD0C24VjvnyAkMIe2Cmrhk95nxlPcxU3OKhGE=";

/**
 * The shell every hosted page shares: document, themed styles, the realm's branding, and the footer.
 * A client may also choose a light or dark palette and a vertical split layout (see theme.ts). With neither, the page is exactly
 * the single centered card it always was. `nonce` goes on the single <style> element (the one script is allowed by hash) so the page can run a strict
 * Content-Security-Policy with no 'unsafe-inline'; every per-client value reaches the page as escaped text, a validated
 * #rrggbb custom property, or an https image URL, never as free-form CSS.
 */
export function layout({ title, branding, nonce, content, css: pageCss = "" }: { title: string; branding: Branding; nonce: string; content: SafeHtml; css?: string }): string {
  const customLogo = safeLogoUrl(branding.logoUrl);
  const split = branding.layout === "split-left" || branding.layout === "split-right";
  const palette = branding.mode === "light" ? FORCE_LIGHT_CSS : branding.mode === "dark" ? FORCE_DARK_CSS : "";
  // Palette first, accent last: the accent must win over the palette's default accent.
  const css = `${STYLES}${palette}${split ? SPLIT_CSS : ""}${pageCss}:root{${accentCss(branding.accentColor)}}`;
  const card = html`${brand(branding, customLogo)}
    ${content}
    ${footer(customLogo)}`;
  return html`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex" />
  <title>${title} · ${branding.displayName}</title>
  <style nonce="${nonce}">${raw(css)}</style>
  <script>${raw(SUBMIT_ONCE_JS)}</script>
</head>
${split
    ? html`<body class="split ${branding.layout === "split-right" ? "split-right" : "split-left"}">
  <div class="split-wrap">
    ${branding.layout === "split-right" ? html`<main class="panel"><div class="card">
    ${card}
    </div></main>${hero(branding)}` : html`${hero(branding)}<main class="panel"><div class="card">
    ${card}
    </div></main>`}
  </div>
</body>`
    : html`<body>
  <main class="card">
    ${card}
  </main>
</body>`}
</html>`.value;
}

/** The Content-Security-Policy for a hosted page. `formTargets` lists extra origins a form may send the browser on to. */
export function contentSecurityPolicy(nonce: string, formTargets: string[] = [], imageOrigins: string[] = []): string {
  return [
    "default-src 'none'",
    `style-src 'nonce-${nonce}'`,
    // Only SUBMIT_ONCE_JS, by hash (see there why not the nonce); never 'unsafe-inline', 'unsafe-eval', a nonce or a host.
    `script-src 'sha256-${SUBMIT_ONCE_SHA256}'`,
    // Images: this site, inline data URLs (small logos), and exactly the hosts of the logo and hero image being shown. Never "https:".
    `img-src 'self' data:${imageOrigins.length ? ` ${imageOrigins.map(escapeHtml).join(" ")}` : ""}`,
    // Chrome and Safari apply form-action to the redirect that follows a POST, so the client's own origin must be listed.
    `form-action 'self' ${formTargets.map(escapeHtml).join(" ")}`.trim(),
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; ");
}
