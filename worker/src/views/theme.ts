// Turns a realm's branding into something safe to put on a page.

/** The Authflared mark, served from the app's static assets (a small trimmed copy of the full logo). */
export const AUTHFLARED_MARK = "/assets/authflared-mark.png";

import { HEX_COLOR, IMAGE_DATA_URL, isHeroImage, type ClientBranding, type Layout, type Mode } from "../domain/client-branding";

export type { ClientBranding, Layout, Mode };

/** What a hosted page needs to look like. The first three come from the realm; a client may override any of them and add the rest. */
export type Branding = {
  displayName: string; logoUrl: string | null; accentColor: string | null;
  layout?: Layout | null; mode?: Mode | null;
  heroImageUrl?: string | null; heroHeadline?: string | null; heroTagline?: string | null;
};

/** A client's design laid over the realm's, field by field. A client that sets nothing leaves the realm's design untouched. */
export function withClientBranding(realm: Branding, client: ClientBranding | null | undefined): Branding {
  if (!client) return realm;
  return {
    ...realm,
    logoUrl: client.logoUrl ?? realm.logoUrl,
    accentColor: client.accentColor ?? realm.accentColor,
    layout: client.layout ?? realm.layout ?? null,
    mode: client.mode ?? realm.mode ?? null,
    heroImageUrl: client.heroImageUrl ?? realm.heroImageUrl ?? null,
    heroHeadline: client.heroHeadline ?? realm.heroHeadline ?? null,
    heroTagline: client.heroTagline ?? realm.heroTagline ?? null,
  };
}

/** An https image URL or an uploaded photo's path, or null. Unlike the logo, the hero image is never an inline data URL (it would bloat every page and the stored row). */
export function safeHeroUrl(url: string | null | undefined): string | null {
  return url && isHeroImage(url) ? url : null;
}


/** WCAG relative luminance of a #rrggbb color, from 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/** White or near-black, whichever reads better on `background`. */
export const readableOn = (background: string) => (contrast(luminance(background), 1) >= contrast(luminance(background), luminance("#111111")) ? "#ffffff" : "#111111");

/** CSS custom properties for the realm's accent color, or "" to use the default theme. Only a valid #rrggbb is ever emitted. */
export function accentCss(accentColor: string | null): string {
  return accentColor && HEX_COLOR.test(accentColor) ? `--accent:${accentColor};--on-accent:${readableOn(accentColor)};` : "";
}

/** The logo if it is an https image or an inline image data URL. Anything else (javascript:, http:, file:) is dropped. */
export function safeLogoUrl(logoUrl: string | null): string | null {
  if (!logoUrl) return null;
  if (IMAGE_DATA_URL.test(logoUrl)) return logoUrl;
  try { return new URL(logoUrl).protocol === "https:" ? logoUrl : null; } catch { return null; }
}

/** The https origins of the images this page shows (the logo and the hero), so the page's policy can allow exactly those and no other host. */
export function imageOrigins(branding: Branding): string[] {
  const urls = [safeLogoUrl(branding.logoUrl), safeHeroUrl(branding.heroImageUrl)];
  const origins = new Set<string>();
  for (const url of urls) {
    if (!url || url.startsWith("data:")) continue;
    try { origins.add(new URL(url).origin); } catch { /* not a URL: it was not rendered either */ }
  }
  return [...origins];
}
