import { asc, desc, eq, gt, isNull, lte, or } from "drizzle-orm";
import {
  isWaiting,
  KEY_ACTIVATION_DELAY_SECONDS,
  KEY_RETIREMENT_SECONDS,
  rotationDue,
  signingKeyAt,
} from "../domain/signing-keys";
import { decryptPrivateJwk, encryptPrivateJwk, generateSigningKey, importSigningKey, type PublicJwk } from "../lib/jwt";
import type { SigningKey } from "../schemas/signing-key";
import { signingKeys } from "./schema";
import { ScopedRepository } from "./scoped";
import { isoFromSeconds } from "./sql";

type Row = typeof signingKeys.$inferSelect;

export type Signer = { kid: string; key: CryptoKey };

/**
 * Private keys this isolate already decrypted and imported, so it does that once and not for every token. They cannot be
 * exported again, and are gone when the isolate is.
 */
const importedKeys = new Map<string, CryptoKey>();
const MAX_IMPORTED_KEYS = 200;

const nowSeconds = () => Math.floor(Date.now() / 1000);
const aad = (realmId: string, kid: string) => `${realmId}:${kid}`;

/**
 * A realm's token-signing keys. The private half is stored encrypted under `secret` (a Worker secret), and the key a
 * realm signs with is created the first time anything needs it. Which key signs, and which are still accepted, follows from
 * their dates (domain/signing-keys.ts), so a rotation needs no job to finish it.
 */
export class SigningKeyRepository extends ScopedRepository {
  /** The key new tokens are signed with. Creates the realm's first key if it has none. */
  async signer(secret: string, now = nowSeconds()): Promise<Signer> {
    const row = signingKeyAt(await this.ensurePublished(secret, now), now);
    if (!row) throw new Error("This realm has no key that may sign yet.");
    // Whether the key may still sign was just read from the database, so a replaced key is never used from the cache.
    const cacheKey = `${secret}:${this.realmId}:${row.kid}:${row.privateJwkIv}`;
    const cached = importedKeys.get(cacheKey);
    if (cached) return { kid: row.kid, key: cached };
    const jwk = await decryptPrivateJwk(
      secret,
      { ciphertext: row.privateJwkEnc, iv: row.privateJwkIv },
      aad(this.realmId, row.kid),
    );
    const key = await importSigningKey(jwk);
    if (importedKeys.size >= MAX_IMPORTED_KEYS) importedKeys.clear();
    importedKeys.set(cacheKey, key);
    return { kid: row.kid, key };
  }

  /** Every public key a token might be verified against, the signing one first: also the next one, and retiring ones until they are removed. */
  async publicKeys(secret: string, now = nowSeconds()): Promise<PublicJwk[]> {
    const rows = await this.ensurePublished(secret, now);
    const signing = signingKeyAt(rows, now);
    return [...rows.filter((row) => row === signing), ...rows.filter((row) => row !== signing)].map(
      (row) => JSON.parse(row.publicJwk) as PublicJwk,
    );
  }

  /** What an administrator sees. Never the private half. */
  async list(
    { limit, offset }: { limit: number; offset: number },
    now = nowSeconds(),
  ): Promise<{ signingKeys: SigningKey[]; total: number }> {
    const rows = await this.published(now);
    const signing = signingKeyAt(rows, now);
    const keys = rows.map((row) => describe(row, row === signing, now));
    return { signingKeys: keys.slice(offset, offset + limit), total: keys.length };
  }

  /**
   * Starts a rotation: the new key is published now and signs after KEY_ACTIVATION_DELAY_SECONDS. Null when one is already
   * waiting. Both statements run in one transaction and the unique index allows one active key, so of two administrators
   * rotating at once exactly one wins.
   */
  async rotate(secret: string, now = nowSeconds()): Promise<SigningKey | null> {
    await this.ensurePublished(secret, now);
    const activatesAt = now + KEY_ACTIVATION_DELAY_SECONDS;
    const fresh = await this.newKey(secret, activatesAt, now);
    const [, inserted] = await this.orm.batch([
      this.orm
        .update(signingKeys)
        .set({ status: "retired", retiredAt: activatesAt, removesAt: activatesAt + KEY_RETIREMENT_SECONDS })
        .where(
          this.inRealm(
            signingKeys,
            eq(signingKeys.status, "active"),
            or(isNull(signingKeys.activatesAt), lte(signingKeys.activatesAt, now)),
          ),
        ),
      this.orm
        .insert(signingKeys)
        .values({ ...fresh, realmId: this.realmId })
        .onConflictDoNothing()
        .returning(),
    ]);
    return inserted[0] ? describe(inserted[0], false, now) : null;
  }

  /** For a leaked key: deletes every key and signs with a new one at once, so nothing signed before is accepted any more. */
  async replaceAll(secret: string, now = nowSeconds()): Promise<SigningKey> {
    const fresh = await this.newKey(secret, null, now);
    const [, inserted] = await this.orm.batch([
      this.orm.delete(signingKeys).where(this.inRealm(signingKeys)),
      this.orm
        .insert(signingKeys)
        .values({ ...fresh, realmId: this.realmId })
        .returning(),
    ]);
    return describe(inserted[0], true, now);
  }

  /** Rotates if the newest key has been signing for `days`. Null when it is not time yet, or the realm never needed a key. */
  async rotateIfDue(secret: string, days: number, now = nowSeconds()): Promise<SigningKey | null> {
    const newest = (await this.published(now)).find((row) => row.status === "active");
    return newest && rotationDue(newest, days, now) ? this.rotate(secret, now) : null;
  }

  /** Deletes keys past their removal date. They already stopped being accepted then; this drops the encrypted private half too. */
  async purgeRemoved(now = nowSeconds()): Promise<void> {
    await this.orm.delete(signingKeys).where(this.inRealm(signingKeys, lte(signingKeys.removesAt, now)));
  }

  private published(now: number): Promise<Row[]> {
    return this.orm
      .select()
      .from(signingKeys)
      .where(this.inRealm(signingKeys, or(isNull(signingKeys.removesAt), gt(signingKeys.removesAt, now))))
      .orderBy(asc(signingKeys.status), desc(signingKeys.createdAt), asc(signingKeys.kid));
  }

  private async ensurePublished(secret: string, now: number): Promise<Row[]> {
    const existing = await this.published(now);
    if (existing.length > 0) return existing;
    // Two requests can both get here. The unique index on the active key lets exactly one insert win; the other is
    // ignored, and both then read back whichever key won.
    await this.orm
      .insert(signingKeys)
      .values({ ...(await this.newKey(secret, null, now)), realmId: this.realmId })
      .onConflictDoNothing();
    return this.published(now);
  }

  private async newKey(secret: string, activatesAt: number | null, now: number) {
    const created = await generateSigningKey();
    const sealed = await encryptPrivateJwk(secret, created.privateJwk, aad(this.realmId, created.kid));
    return {
      kid: created.kid,
      publicJwk: JSON.stringify(created.publicJwk),
      privateJwkEnc: sealed.ciphertext,
      privateJwkIv: sealed.iv,
      activatesAt,
      createdAt: now,
    };
  }
}

const describe = (row: Row, signing: boolean, now: number): SigningKey => ({
  id: row.kid,
  status: signing ? "signing" : isWaiting(row, now) ? "waiting" : "retiring",
  createdAt: isoFromSeconds(row.createdAt),
  signsFrom: isoFromSeconds(row.activatesAt ?? row.createdAt),
  signsUntil: row.retiredAt === null ? null : isoFromSeconds(row.retiredAt),
  removedAt: row.removesAt === null ? null : isoFromSeconds(row.removesAt),
});
