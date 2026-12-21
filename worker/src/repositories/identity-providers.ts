import { count, desc, eq, getTableColumns, sql } from "drizzle-orm";
import type {
  CreateIdentityProvider,
  IdentityProvider,
  IdentityProviderListFilter,
  UpdateIdentityProvider,
} from "../schemas/identity-provider";
import { federatedIdentities, identityProviders } from "./schema";
import { ScopedRepository } from "./scoped";
import { defined, isUniqueViolation, isoFromSeconds } from "./sql";

export class IdentityProviderExistsError extends Error {}
/** Another person is already linked to this account at the provider. */
export class FederatedIdentityTakenError extends Error {}

/** A secret already sealed by the caller: this repository never sees the plaintext. */
export type SealedSecret = { ciphertext: string; iv: string };

/** Everything the sign-in flow needs, including the sealed secret. Never returned by the API. */
export type ProviderForSignIn = {
  id: string;
  alias: string;
  displayName: string;
  issuer: string;
  clientId: string;
  secret: SealedSecret;
  scopes: string;
  status: "enabled" | "disabled";
  allowSignUp: boolean;
};

const linkedUsers = sql<number>`(SELECT COUNT(*) FROM ${federatedIdentities} WHERE ${federatedIdentities.providerId} = ${identityProviders.id})`;

const toProvider = (
  row: typeof identityProviders.$inferSelect & { linkedUsers: number },
  redirectUri: string,
): IdentityProvider => ({
  id: row.id,
  realmId: row.realmId,
  alias: row.alias,
  displayName: row.displayName,
  issuer: row.issuer,
  clientId: row.clientId,
  hasClientSecret: true,
  scopes: row.scopes,
  status: row.status,
  allowSignUp: row.allowSignUp,
  linkedUsers: row.linkedUsers,
  redirectUri,
  createdAt: isoFromSeconds(row.createdAt),
  updatedAt: isoFromSeconds(row.updatedAt),
});

/**
 * A realm's external identity providers and the links from their accounts to local users, for exactly one realm. The client
 * secret is stored sealed and only `forSignIn` returns it.
 */
export class IdentityProviderRepository extends ScopedRepository {
  async get(id: string, redirectUri: string): Promise<IdentityProvider | null> {
    const [row] = await this.orm
      .select({ ...getTableColumns(identityProviders), linkedUsers })
      .from(identityProviders)
      .where(this.inRealm(identityProviders, eq(identityProviders.id, id)));
    return row ? toProvider(row, redirectUri) : null;
  }

  async list(
    filter: IdentityProviderListFilter,
    redirectUri: string,
  ): Promise<{ providers: IdentityProvider[]; total: number }> {
    const where = this.inRealm(identityProviders);
    const rows = await this.orm
      .select({ ...getTableColumns(identityProviders), linkedUsers })
      .from(identityProviders)
      .where(where)
      .orderBy(desc(identityProviders.createdAt), desc(identityProviders.id))
      .limit(filter.limit)
      .offset(filter.offset);
    const [counted] = await this.orm.select({ total: count() }).from(identityProviders).where(where);
    return { providers: rows.map((row) => toProvider(row, redirectUri)), total: counted?.total ?? 0 };
  }

  /** The buttons for the sign-in page: enabled providers only, with nothing secret. */
  async enabled(): Promise<{ alias: string; displayName: string; issuer: string }[]> {
    return this.orm
      .select({
        alias: identityProviders.alias,
        displayName: identityProviders.displayName,
        issuer: identityProviders.issuer,
      })
      .from(identityProviders)
      .where(this.inRealm(identityProviders, eq(identityProviders.status, "enabled")))
      .orderBy(identityProviders.displayName, identityProviders.alias);
  }

  async forSignIn(alias: string): Promise<ProviderForSignIn | null> {
    const [row] = await this.orm
      .select()
      .from(identityProviders)
      .where(this.inRealm(identityProviders, eq(identityProviders.alias, alias)));
    return row ? this.toSignIn(row) : null;
  }

  async forSignInById(id: string): Promise<ProviderForSignIn | null> {
    const [row] = await this.orm
      .select()
      .from(identityProviders)
      .where(this.inRealm(identityProviders, eq(identityProviders.id, id)));
    return row ? this.toSignIn(row) : null;
  }

  private toSignIn(row: typeof identityProviders.$inferSelect): ProviderForSignIn {
    return {
      id: row.id,
      alias: row.alias,
      displayName: row.displayName,
      issuer: row.issuer,
      clientId: row.clientId,
      secret: { ciphertext: row.clientSecretCiphertext, iv: row.clientSecretIv },
      scopes: row.scopes,
      status: row.status,
      allowSignUp: row.allowSignUp,
    };
  }

  async create(
    input: Omit<CreateIdentityProvider, "clientSecret">,
    secret: SealedSecret,
    redirectUri: string,
  ): Promise<IdentityProvider> {
    const id = crypto.randomUUID();
    try {
      await this.orm.insert(identityProviders).values({
        id,
        realmId: this.realmId,
        alias: input.alias,
        displayName: input.displayName,
        issuer: input.issuer,
        clientId: input.clientId,
        ...defined({ scopes: input.scopes, status: input.status, allowSignUp: input.allowSignUp }),
        clientSecretCiphertext: secret.ciphertext,
        clientSecretIv: secret.iv,
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new IdentityProviderExistsError(input.alias);
      throw error;
    }
    return (await this.get(id, redirectUri))!;
  }

  async update(
    id: string,
    patch: Omit<UpdateIdentityProvider, "clientSecret">,
    secret: SealedSecret | null,
    redirectUri: string,
  ): Promise<IdentityProvider | null> {
    const changes = {
      ...defined({
        displayName: patch.displayName,
        issuer: patch.issuer,
        clientId: patch.clientId,
        scopes: patch.scopes,
        status: patch.status,
        allowSignUp: patch.allowSignUp,
      }),
      ...(secret ? { clientSecretCiphertext: secret.ciphertext, clientSecretIv: secret.iv } : {}),
    };
    if (Object.keys(changes).length > 0) {
      await this.orm
        .update(identityProviders)
        .set(changes)
        .where(this.inRealm(identityProviders, eq(identityProviders.id, id)));
    }
    return this.get(id, redirectUri);
  }

  /** Removes the provider and, with it, every link from its accounts. Nobody is deleted; a person with a password can still sign in. */
  async delete(id: string): Promise<boolean> {
    const deleted = await this.orm
      .delete(identityProviders)
      .where(this.inRealm(identityProviders, eq(identityProviders.id, id)))
      .returning({ id: identityProviders.id });
    return deleted.length > 0;
  }

  // --- Links from a provider's account to a local user ------------------------------------------------------------------

  /** The local user a provider's account (its `sub`) is linked to, if any. */
  async linkedUser(providerId: string, subject: string): Promise<string | null> {
    const [row] = await this.orm
      .select({ userId: federatedIdentities.userId })
      .from(federatedIdentities)
      .where(
        this.inRealm(
          federatedIdentities,
          eq(federatedIdentities.providerId, providerId),
          eq(federatedIdentities.subject, subject),
        ),
      );
    return row?.userId ?? null;
  }

  /** True when this person already has an account at the provider linked, whatever its subject. */
  async hasLink(providerId: string, userId: string): Promise<boolean> {
    const [row] = await this.orm
      .select({ userId: federatedIdentities.userId })
      .from(federatedIdentities)
      .where(
        this.inRealm(
          federatedIdentities,
          eq(federatedIdentities.providerId, providerId),
          eq(federatedIdentities.userId, userId),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async link(providerId: string, subject: string, userId: string): Promise<void> {
    try {
      await this.orm.insert(federatedIdentities).values({ realmId: this.realmId, providerId, subject, userId });
    } catch (error) {
      if (isUniqueViolation(error)) throw new FederatedIdentityTakenError(subject);
      throw error;
    }
  }
}
