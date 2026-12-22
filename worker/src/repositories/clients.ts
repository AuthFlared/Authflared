import { count, desc, eq, sql } from "drizzle-orm";
import { generateSecret, sha256Hex, timingSafeEqual } from "../lib/secret";
import { ClientBrandingSchema } from "../schemas/client";
import type {
  Client,
  ClientKind,
  ClientListFilter,
  ClientSummary,
  CreateClient,
  UpdateClient,
} from "../schemas/client";
import { clients } from "./schema";
import { ScopedRepository } from "./scoped";
import { defined, isUniqueViolation, isoFromSeconds } from "./sql";

type ClientRow = typeof clients.$inferSelect;

export class ClientExistsError extends Error {}
export class NoSecretError extends Error {}

// The secret hash never leaves this file: toClient exposes only whether a secret exists and its last four characters.
/** Stored JSON back to a design. Anything that no longer passes the rules (edited by hand, or a rule that got stricter) is dropped, so a bad row can never reach a page. */
function parseBranding(raw: string | null): Client["branding"] {
  if (raw === null) return null;
  try {
    const parsed = ClientBrandingSchema.safeParse(JSON.parse(raw));
    return parsed.success && Object.keys(parsed.data).length > 0 ? parsed.data : null;
  } catch {
    return null;
  }
}

const toClient = (row: ClientRow): Client => ({
  id: row.id,
  realmId: row.realmId,
  clientId: row.clientId,
  name: row.name,
  description: row.description,
  protocol: row.protocol,
  type: row.type,
  status: row.status,
  redirectUris: row.redirectUris,
  grantTypes: row.grantTypes,
  requirePkce: row.requirePkce,
  branding: parseBranding(row.branding),
  hasSecret: row.secretHash !== null,
  secretLast4: row.secretLast4,
  secretRotatedAt: row.secretRotatedAt === null ? null : isoFromSeconds(row.secretRotatedAt),
  createdAt: isoFromSeconds(row.createdAt),
  updatedAt: isoFromSeconds(row.updatedAt),
});

function parseScopes(raw: string | null | undefined): string[] {
  try {
    const value = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter((scope): scope is string => typeof scope === "string") : [];
  } catch {
    return [];
  }
}

/** The SQL form of isServiceClient (domain/client-rules.ts). */
const IS_SERVICE = sql`(${clients.type} = 'confidential' AND json_array_length(${clients.grantTypes}) = 1 AND json_extract(${clients.grantTypes}, '$[0]') = 'client_credentials')`;
const ofKind = (kind: ClientKind | undefined) =>
  kind === undefined ? undefined : kind === "service" ? IS_SERVICE : sql`NOT ${IS_SERVICE}`;

/** The design as stored: JSON text, or null for "use the realm's". `undefined` means "not part of this change". */
const brandingText = (branding: CreateClient["branding"] | undefined) =>
  branding === undefined ? undefined : branding === null ? null : JSON.stringify(branding);

const nowSeconds = () => Math.floor(Date.now() / 1000);

type Created = { client: Client; secret: string | null };

/** Every client operation, for exactly one realm. See ScopedRepository. */
export class ClientRepository extends ScopedRepository {
  async get(id: string): Promise<Client | null> {
    const [row] = await this.orm
      .select()
      .from(clients)
      .where(this.inRealm(clients, eq(clients.id, id)));
    return row ? toClient(row) : null;
  }

  /** Finds a client by its public OAuth `client_id`, which is how an authorization request names it. */
  async findByClientId(clientId: string): Promise<Client | null> {
    const [row] = await this.orm
      .select()
      .from(clients)
      .where(this.inRealm(clients, eq(clients.clientId, clientId)));
    return row ? toClient(row) : null;
  }

  /** Whether `secret` is this client's secret. The stored hash is compared here and never returned. */
  async verifySecret(id: string, secret: string): Promise<boolean> {
    const [row] = await this.orm
      .select({ secretHash: clients.secretHash })
      .from(clients)
      .where(this.inRealm(clients, eq(clients.id, id)));
    const presented = await sha256Hex(secret);
    return row?.secretHash != null && timingSafeEqual(presented, row.secretHash);
  }

  /** What this client may request with the client_credentials grant. Empty unless someone allowed something for it. */
  async serviceScopes(id: string): Promise<string[]> {
    const [row] = await this.orm
      .select({ serviceScopes: clients.serviceScopes })
      .from(clients)
      .where(this.inRealm(clients, eq(clients.id, id)));
    return parseScopes(row?.serviceScopes);
  }

  /** Replaces the client's allow-list for the client_credentials grant. False when there is no such client. */
  async setServiceScopes(id: string, scopes: string[]): Promise<boolean> {
    const result = await this.orm
      .update(clients)
      .set({ serviceScopes: JSON.stringify([...new Set(scopes)]) })
      .where(this.inRealm(clients, eq(clients.id, id)));
    return result.meta.changes > 0;
  }

  /** The origins applications in this realm are registered to return to (enabled clients only). */
  async redirectOrigins(): Promise<Set<string>> {
    const rows = await this.orm
      .select({ redirectUris: clients.redirectUris })
      .from(clients)
      .where(this.inRealm(clients, eq(clients.status, "enabled")));
    const origins = new Set<string>();
    for (const row of rows) {
      for (const uri of row.redirectUris) {
        try {
          const origin = new URL(uri).origin;
          if (origin !== "null") origins.add(origin);
        } catch {
          /* ignore a malformed stored value */
        }
      }
    }
    return origins;
  }

  async list(filter: ClientListFilter): Promise<{ clients: Client[]; total: number }> {
    const where = this.filter(filter);
    const rows = await this.orm
      .select()
      .from(clients)
      .where(where)
      .orderBy(desc(clients.createdAt), desc(clients.id))
      .limit(filter.limit)
      .offset(filter.offset);
    const [counted] = await this.orm.select({ total: count() }).from(clients).where(where);
    return { clients: rows.map(toClient), total: counted?.total ?? 0 };
  }

  /** The machines of this realm, with the scopes each may ask for. */
  async listServiceAccounts(
    filter: Pick<ClientListFilter, "search" | "status" | "limit" | "offset">,
  ): Promise<{ accounts: { client: Client; scopes: string[] }[]; total: number }> {
    const where = this.filter({ ...filter, kind: "service" });
    const rows = await this.orm
      .select()
      .from(clients)
      .where(where)
      .orderBy(desc(clients.createdAt), desc(clients.id))
      .limit(filter.limit)
      .offset(filter.offset);
    const [counted] = await this.orm.select({ total: count() }).from(clients).where(where);
    return {
      accounts: rows.map((row) => ({ client: toClient(row), scopes: parseScopes(row.serviceScopes) })),
      total: counted?.total ?? 0,
    };
  }

  async summary(kind?: ClientKind): Promise<ClientSummary> {
    const [row] = await this.orm
      .select({
        total: count(),
        enabled: sql<number>`COALESCE(SUM(${clients.status} = 'enabled'), 0)`,
        disabled: sql<number>`COALESCE(SUM(${clients.status} = 'disabled'), 0)`,
        oidc: sql<number>`COALESCE(SUM(${clients.protocol} = 'oidc'), 0)`,
        confidential: sql<number>`COALESCE(SUM(${clients.type} = 'confidential'), 0)`,
      })
      .from(clients)
      .where(this.inRealm(clients, ofKind(kind)));
    return row ?? { total: 0, enabled: 0, disabled: 0, oidc: 0, confidential: 0 };
  }

  /** `input` must already have its defaults applied and have passed the client rules. */
  async create(
    input: CreateClient & Required<Pick<CreateClient, "redirectUris" | "grantTypes" | "requirePkce">>,
  ): Promise<Created> {
    const id = crypto.randomUUID();
    const type = input.type ?? "confidential";
    const secret = type === "confidential" ? generateSecret() : null;
    try {
      await this.orm.insert(clients).values({
        ...input,
        type,
        branding: brandingText(input.branding),
        ...(secret
          ? { secretHash: await sha256Hex(secret), secretLast4: secret.slice(-4), secretRotatedAt: nowSeconds() }
          : {}),
        id,
        realmId: this.realmId,
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ClientExistsError(input.clientId);
      throw error;
    }
    return { client: (await this.get(id))!, secret };
  }

  async update(id: string, patch: UpdateClient): Promise<Client | null> {
    const changes = defined({ ...patch, branding: brandingText(patch.branding) });
    if (Object.keys(changes).length > 0) {
      const result = await this.orm
        .update(clients)
        .set(changes)
        .where(this.inRealm(clients, eq(clients.id, id)));
      if (result.meta.changes === 0) return null;
    }
    return this.get(id);
  }

  /** Replaces the secret. The old one stops working immediately. Throws NoSecretError for a public client. */
  async rotateSecret(id: string): Promise<Created | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (current.type === "public") throw new NoSecretError(current.clientId);
    const secret = generateSecret();
    await this.orm
      .update(clients)
      .set({ secretHash: await sha256Hex(secret), secretLast4: secret.slice(-4), secretRotatedAt: nowSeconds() })
      .where(this.inRealm(clients, eq(clients.id, id)));
    return { client: (await this.get(id))!, secret };
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.orm.delete(clients).where(this.inRealm(clients, eq(clients.id, id)));
    return result.meta.changes > 0;
  }

  // `instr` rather than LIKE: D1 rejects LIKE patterns over 50 bytes, and instr needs no escaping of % and _.
  private filter(filter: Pick<ClientListFilter, "search" | "status" | "protocol" | "kind">) {
    const term = filter.search?.trim().toLowerCase();
    return this.inRealm(
      clients,
      ofKind(filter.kind),
      filter.status ? eq(clients.status, filter.status) : undefined,
      filter.protocol ? eq(clients.protocol, filter.protocol) : undefined,
      term ? sql`(instr(${clients.clientId}, ${term}) > 0 OR instr(lower(${clients.name}), ${term}) > 0)` : undefined,
    );
  }
}
