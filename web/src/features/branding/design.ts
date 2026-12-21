import type { components } from "@/api/schema";

// The sign-in page design the console edits. The same five fields exist on a realm (its default) and on a client (an override);
// a client's design is laid over the realm's field by field, so an empty field means "use the realm's".
export type Design = {
  layout?: "centered" | "split-left" | "split-right";
  mode?: "light" | "dark" | "auto";
  accentColor?: string;
  heroImageUrl?: string;
  heroHeadline?: string;
  heroTagline?: string;
};
export type RealmBranding = components["schemas"]["RealmBranding"];
export type ClientBranding = components["schemas"]["ClientBranding"];

export const MAX_HEADLINE = 80;
export const MAX_TAGLINE = 200;

export const LAYOUT_OPTIONS: { value: NonNullable<Design["layout"]>; label: string; description: string }[] = [
  { value: "centered", label: "Centered", description: "One card in the middle." },
  { value: "split-left", label: "Image left", description: "Photo on the left, form on the right." },
  { value: "split-right", label: "Image right", description: "Form on the left, photo on the right." },
];
export const MODE_OPTIONS: { value: NonNullable<Design["mode"]>; label: string }[] = [
  { value: "auto", label: "Match device" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** The saved shape: only fields that were set, or null when nothing is. An empty string never reaches the API. */
export function toSaved<T extends Design>(design: T): T | null {
  const entries = Object.entries(design).filter(([, value]) => typeof value === "string" && value.trim() !== "");
  return entries.length === 0
    ? null
    : (Object.fromEntries(entries.map(([key, value]) => [key, String(value).trim()])) as T);
}

export const isHttps = (value: string) => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

const UPLOADED = /^\/realms\/[a-z0-9][a-z0-9-]*\/branding\/[0-9a-f]{64}\.(png|jpg|webp)$/;

/** What is wrong with a design, field by field. Empty strings are fine: they mean "not set". */
export function designErrors(design: Design): Partial<Record<"heroImageUrl" | "heroHeadline" | "heroTagline", string>> {
  const errors: Partial<Record<"heroImageUrl" | "heroHeadline" | "heroTagline", string>> = {};
  const image = design.heroImageUrl?.trim();
  if (image && !UPLOADED.test(image) && (image.length > 2048 || !isHttps(image)))
    errors.heroImageUrl = "Use an https:// image URL or upload a photo.";
  if ((design.heroHeadline?.trim().length ?? 0) > MAX_HEADLINE)
    errors.heroHeadline = `Up to ${MAX_HEADLINE} characters.`;
  if ((design.heroTagline?.trim().length ?? 0) > MAX_TAGLINE) errors.heroTagline = `Up to ${MAX_TAGLINE} characters.`;
  return errors;
}

/** A client's design over a realm's, the same rule the hosted page applies. */
export const merged = (base: Design, over: Design): Design => ({
  layout: over.layout || base.layout,
  mode: over.mode || base.mode,
  accentColor: over.accentColor || base.accentColor,
  heroImageUrl: over.heroImageUrl?.trim() || base.heroImageUrl,
  heroHeadline: over.heroHeadline?.trim() || base.heroHeadline,
  heroTagline: over.heroTagline?.trim() || base.heroTagline,
});
