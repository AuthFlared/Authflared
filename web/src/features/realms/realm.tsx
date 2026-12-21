import { createContext, useContext } from "react";
import type { components } from "@/api/schema";

export type ApiRealm = components["schemas"]["Realm"];

// What the UI needs to draw a realm (switcher, avatar, breadcrumb), plus the full record from the API.
export type Realm = { id: string; label: string; initial: string; logoUrl?: string; color?: string; data: ApiRealm };

export const toRealm = (api: ApiRealm): Realm => ({
  id: api.name,
  label: api.displayName,
  initial: (api.displayName.trim()[0] ?? api.name[0]).toUpperCase(),
  logoUrl: api.logoUrl ?? undefined,
  color: api.accentColor ?? undefined,
  data: api,
});

export const RealmContext = createContext<Realm | null>(null);

export function useRealm(): Realm {
  const realm = useContext(RealmContext);
  if (!realm) throw new Error("useRealm must be used while a realm is loaded.");
  return realm;
}

export const realmIssuer = (realm: Pick<Realm, "id">) => `${window.location.origin}/realms/${realm.id}`;

/** Where an application sends people to sign in to this realm. */
export const realmAuthorizeUrl = (realm: Pick<Realm, "id">) => `${realmIssuer(realm)}/oauth/authorize`;

export const slugify = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

export const REALM_NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
