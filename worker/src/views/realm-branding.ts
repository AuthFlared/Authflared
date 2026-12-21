import type { ClientBranding } from "../domain/client-branding";
import type { Realm } from "../schemas/realm";
import { withClientBranding, type Branding } from "./theme";

/**
 * What a hosted page looks like: the realm's own design (name, logo, accent color and its default layout, mode and hero), with
 * the client's design laid over it, field by field, when the page is for a known client. Every hosted page asks this one function.
 */
export const brandingOf = (realm: Realm, client?: { branding: ClientBranding | null }): Branding =>
  withClientBranding(
    {
      displayName: realm.displayName,
      logoUrl: realm.logoUrl,
      accentColor: realm.accentColor,
      layout: realm.branding?.layout ?? null,
      mode: realm.branding?.mode ?? null,
      heroImageUrl: realm.branding?.heroImageUrl ?? null,
      heroHeadline: realm.branding?.heroHeadline ?? null,
      heroTagline: realm.branding?.heroTagline ?? null,
    },
    client?.branding,
  );
