import { isUploadedImagePath } from "./branding-image";

// The per-client sign-in page design: the one place that says what is allowed. The admin API validates with it and the page
// renderer (views/theme.ts) builds on it, so a value that is accepted here is always safe to put on a page.

export const LAYOUTS = ["centered", "split-left", "split-right"] as const;
export const MODES = ["light", "dark", "auto"] as const;
export type Layout = (typeof LAYOUTS)[number];
export type Mode = (typeof MODES)[number];

/** Every field optional: a missing one falls back to the realm's design. Stored as JSON in clients.branding. */
export type ClientBranding = {
  layout?: Layout;
  mode?: Mode;
  accentColor?: string;
  logoUrl?: string;
  heroImageUrl?: string;
  heroHeadline?: string;
  heroTagline?: string;
};

export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
export const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
export const MAX_URL_LENGTH = 2048;
export const MAX_LOGO_LENGTH = 200_000; // an inline logo lives in the client's row; the realm's own limit is larger
export const MAX_HEADLINE = 80;
export const MAX_TAGLINE = 200;

/** https only (no http, javascript:, data:, file:). */
export function isHttpsUrl(value: string): boolean {
  if (value.length > MAX_URL_LENGTH) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/** The split panel's photo: an https URL, or one uploaded here. */
export const isHeroImage = (value: string) => isHttpsUrl(value) || isUploadedImagePath(value);

/** A logo is an https URL or a small inline image. */
export const isLogoValue = (value: string) =>
  (value.length <= MAX_LOGO_LENGTH && IMAGE_DATA_URL.test(value)) || isHttpsUrl(value);

/** Plain text for a page: no control characters (they are never wanted in a headline and can confuse log readers). */
export const isPlainText = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
