import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { realmDomains, realms } from "./schema";

/**
 * Identifier-first sign-in: which realm owns an email domain. This is the one read of realm_domains that is not scoped to a
 * realm, because the realm is exactly what it finds. It returns only what a public caller may learn (the realm's name and
 * display name) and only for an active realm.
 */
export class RealmDomainLookupRepository {
  private readonly orm;

  constructor(db: D1Database) {
    this.orm = drizzle(db);
  }

  async realmForDomain(domain: string): Promise<{ name: string; displayName: string } | null> {
    const [row] = await this.orm
      .select({ name: realms.name, displayName: realms.displayName, status: realms.status })
      .from(realmDomains)
      .innerJoin(realms, eq(realms.id, realmDomains.realmId))
      .where(eq(realmDomains.domain, domain));
    return row && row.status === "active" ? { name: row.name, displayName: row.displayName } : null;
  }
}
