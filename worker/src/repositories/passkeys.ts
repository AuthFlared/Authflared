import { and, eq, lt, or, sql } from "drizzle-orm";
import type { StoredPasskey } from "../lib/passkeys";
import { passkeys } from "./schema";
import { ScopedRepository } from "./scoped";

export type Passkey = StoredPasskey & { id: string; userId: string; lastUsedAt: number | null; createdAt: number };

export const MAX_PASSKEYS_PER_USER = 10;

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** The passkeys of a realm's users. A user can have several: one per device or password manager. */
export class PasskeyRepository extends ScopedRepository {
  async listFor(userId: string): Promise<Passkey[]> {
    return this.orm
      .select()
      .from(passkeys)
      .where(this.inRealm(passkeys, eq(passkeys.userId, userId)))
      .orderBy(passkeys.createdAt, passkeys.id);
  }

  async find(credentialId: string): Promise<Passkey | null> {
    const [row] = await this.orm
      .select()
      .from(passkeys)
      .where(this.inRealm(passkeys, eq(passkeys.credentialId, credentialId)));
    return row ?? null;
  }

  /** False when the user has the most allowed, or the passkey is already enrolled (by anyone in the realm). */
  async add(userId: string, passkey: StoredPasskey & { synced: boolean }): Promise<boolean> {
    if ((await this.listFor(userId)).length >= MAX_PASSKEYS_PER_USER) return false;
    const { credentialId, publicKey, counter, transports, synced } = passkey;
    const added = await this.orm
      .insert(passkeys)
      .values({
        id: crypto.randomUUID(),
        realmId: this.realmId,
        userId,
        credentialId,
        publicKey,
        counter,
        transports,
        synced,
      })
      .onConflictDoNothing()
      .returning({ id: passkeys.id });
    return added.length === 1;
  }

  /**
   * Records a use. The counter must move forward, checked and written in one statement, so of two answers carrying the same
   * counter only one passes. Authenticators without a counter always report 0.
   */
  async recordUse(id: string, counter: number, now = nowSeconds()): Promise<boolean> {
    const moved = or(lt(passkeys.counter, counter), and(eq(passkeys.counter, 0), sql`${counter} = 0`));
    const result = await this.orm
      .update(passkeys)
      .set({ counter, lastUsedAt: now })
      .where(this.inRealm(passkeys, eq(passkeys.id, id), moved));
    return result.meta.changes === 1;
  }

  async remove(userId: string, id: string): Promise<boolean> {
    const result = await this.orm
      .delete(passkeys)
      .where(this.inRealm(passkeys, eq(passkeys.userId, userId), eq(passkeys.id, id)));
    return result.meta.changes === 1;
  }

  async removeAll(userId: string): Promise<void> {
    await this.orm.delete(passkeys).where(this.inRealm(passkeys, eq(passkeys.userId, userId)));
  }
}
