import { decryptPrivateJwk, encryptPrivateJwk, generateSigningKey, importSigningKey, type PublicJwk } from "../lib/jwt";
import { asc, desc, eq } from "drizzle-orm";
import { signingKeys } from "./schema";
import { ScopedRepository } from "./scoped";

const KEY_COLUMNS = {
  kid: signingKeys.kid,
  publicJwk: signingKeys.publicJwk,
  privateJwkEnc: signingKeys.privateJwkEnc,
  privateJwkIv: signingKeys.privateJwkIv,
};
type Row = { kid: string; publicJwk: string; privateJwkEnc: string; privateJwkIv: string };

export type Signer = { kid: string; key: CryptoKey };

const aad = (realmId: string, kid: string) => `${realmId}:${kid}`;

/**
 * A realm's token-signing keys. The private half is stored encrypted under `secret` (a Worker secret), and the key a
 * realm signs with is created the first time anything needs it.
 */
export class SigningKeyRepository extends ScopedRepository {
  /** The key new tokens are signed with. Creates the realm's first key if it has none. */
  async signer(secret: string): Promise<Signer> {
    const row = await this.ensureActive(secret);
    const jwk = await decryptPrivateJwk(
      secret,
      { ciphertext: row.privateJwkEnc, iv: row.privateJwkIv },
      aad(this.realmId, row.kid),
    );
    return { kid: row.kid, key: await importSigningKey(jwk) };
  }

  /** Every public key a token might still be verified against: the active key, and retired ones until they are removed. */
  async publicKeys(secret: string): Promise<PublicJwk[]> {
    await this.ensureActive(secret);
    const rows = await this.orm
      .select(KEY_COLUMNS)
      .from(signingKeys)
      .where(this.inRealm(signingKeys))
      .orderBy(asc(signingKeys.status), desc(signingKeys.createdAt));
    return rows.map((row) => JSON.parse(row.publicJwk) as PublicJwk);
  }

  private async active(): Promise<Row | null> {
    const [row] = await this.orm
      .select(KEY_COLUMNS)
      .from(signingKeys)
      .where(this.inRealm(signingKeys, eq(signingKeys.status, "active")));
    return row ?? null;
  }

  private async ensureActive(secret: string): Promise<Row> {
    const existing = await this.active();
    if (existing) return existing;
    const created = await generateSigningKey();
    const sealed = await encryptPrivateJwk(secret, created.privateJwk, aad(this.realmId, created.kid));
    // Two requests can both get here. The unique index on the active key lets exactly one insert win; the other is
    // ignored, and both then read back whichever key won.
    await this.orm
      .insert(signingKeys)
      .values({
        realmId: this.realmId,
        kid: created.kid,
        publicJwk: JSON.stringify(created.publicJwk),
        privateJwkEnc: sealed.ciphertext,
        privateJwkIv: sealed.iv,
      })
      .onConflictDoNothing();
    const winner = await this.active();
    if (!winner) throw new Error("A signing key could not be created.");
    return winner;
  }
}
