import { count, desc, eq } from "drizzle-orm";
import type { RealmDomain, RealmDomainListFilter } from "../schemas/realm-domain";
import { realmDomains } from "./schema";
import { ScopedRepository } from "./scoped";
import { isUniqueViolation, isoFromSeconds } from "./sql";

/** The domain already belongs to a realm (this one or another): a domain has exactly one realm. */
export class RealmDomainTakenError extends Error {}

const toDomain = (row: typeof realmDomains.$inferSelect): RealmDomain => ({
  id: row.id,
  realmId: row.realmId,
  domain: row.domain,
  createdAt: isoFromSeconds(row.createdAt),
});

/**
 * The email domains of exactly one realm, for the admin API. Discovery, which has to look across realms, is the separate
 * RealmDomainLookupRepository.
 */
export class RealmDomainRepository extends ScopedRepository {
  async list(filter: RealmDomainListFilter): Promise<{ domains: RealmDomain[]; total: number }> {
    const where = this.inRealm(realmDomains);
    const rows = await this.orm
      .select()
      .from(realmDomains)
      .where(where)
      .orderBy(desc(realmDomains.createdAt), desc(realmDomains.id))
      .limit(filter.limit)
      .offset(filter.offset);
    const [counted] = await this.orm.select({ total: count() }).from(realmDomains).where(where);
    return { domains: rows.map(toDomain), total: counted?.total ?? 0 };
  }

  async get(id: string): Promise<RealmDomain | null> {
    const [row] = await this.orm
      .select()
      .from(realmDomains)
      .where(this.inRealm(realmDomains, eq(realmDomains.id, id)));
    return row ? toDomain(row) : null;
  }

  async create(domain: string): Promise<RealmDomain> {
    const id = crypto.randomUUID();
    try {
      await this.orm.insert(realmDomains).values({ id, realmId: this.realmId, domain });
    } catch (error) {
      if (isUniqueViolation(error)) throw new RealmDomainTakenError(domain);
      throw error;
    }
    return (await this.get(id))!;
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.orm.delete(realmDomains).where(this.inRealm(realmDomains, eq(realmDomains.id, id)));
    return result.meta.changes > 0;
  }
}
