import { and, eq, gt } from "drizzle-orm";
import { sha256Hex } from "../lib/secret";
import { setupLinks } from "./schema";
import { ScopedRepository } from "./scoped";

const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * One-time links that create the first administrator. They are written by scripts/setup-link.mjs, which has database access;
 * the Worker can only check and spend them. The database holds the SHA-256 of the token, never the token.
 */
export class SetupLinkRepository extends ScopedRepository {
  async isLive(token: string, now = nowSeconds()): Promise<boolean> {
    const rows = await this.orm
      .select({ id: setupLinks.id })
      .from(setupLinks)
      .where(this.inRealm(setupLinks, and(eq(setupLinks.id, await sha256Hex(token)), gt(setupLinks.expiresAt, now))));
    return rows.length > 0;
  }

  /** Spends the link. True only for the one caller that gets to use it. */
  async consume(token: string, now = nowSeconds()): Promise<boolean> {
    const result = await this.orm
      .delete(setupLinks)
      .where(this.inRealm(setupLinks, and(eq(setupLinks.id, await sha256Hex(token)), gt(setupLinks.expiresAt, now))));
    return result.meta.changes > 0;
  }
}
