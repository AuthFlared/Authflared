import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import type { CreateRole, Role, RoleListFilter, UpdateRole } from "../schemas/role";
import { applicationRoles, clientRoles, rolePermissions, roles, userRoles } from "./schema";
import { ScopedRepository } from "./scoped";
import { defined, isUniqueViolation, isoFromSeconds } from "./sql";

export class RoleExistsError extends Error {}
/** A role cannot be deleted while an application requires it: that would quietly open the application to everyone. */
export class RoleInUseError extends Error {}
/** A list of roles that names one that is not in this realm. */
export class UnknownRoleError extends Error {}

/** The application a rule belongs to, by its row id. Only OAuth clients for now; a SAML service provider would be a second form. */
export type Application = { clientRef: string };

type Row = typeof roles.$inferSelect;

const toRole = (row: Row): Role => ({
  id: row.id,
  realmId: row.realmId,
  name: row.name,
  description: row.description,
  createdAt: isoFromSeconds(row.createdAt),
  updatedAt: isoFromSeconds(row.updatedAt),
});

/**
 * A realm's roles, who holds them, and which applications require them. One repository for the three tables, because a rule
 * is only meaningful across all of them. Every query is for exactly one realm.
 */
export class RoleRepository extends ScopedRepository {
  async get(id: string): Promise<Role | null> {
    const [row] = await this.orm
      .select()
      .from(roles)
      .where(this.inRealm(roles, eq(roles.id, id)));
    return row ? toRole(row) : null;
  }

  async list(filter: RoleListFilter): Promise<{ roles: Role[]; total: number }> {
    const where = this.inRealm(roles);
    const rows = await this.orm
      .select()
      .from(roles)
      .where(where)
      .orderBy(desc(roles.createdAt), desc(roles.id))
      .limit(filter.limit)
      .offset(filter.offset);
    const [counted] = await this.orm.select({ total: count() }).from(roles).where(where);
    return { roles: rows.map(toRole), total: counted?.total ?? 0 };
  }

  async create(input: CreateRole): Promise<Role> {
    const id = crypto.randomUUID();
    try {
      await this.orm.insert(roles).values({ ...input, id, realmId: this.realmId });
    } catch (error) {
      if (isUniqueViolation(error)) throw new RoleExistsError(input.name);
      throw error;
    }
    return (await this.get(id))!;
  }

  async update(id: string, patch: UpdateRole): Promise<Role | null> {
    const changes = defined(patch);
    if (Object.keys(changes).length > 0) {
      await this.orm
        .update(roles)
        .set(changes)
        .where(this.inRealm(roles, eq(roles.id, id)));
    }
    return this.get(id);
  }

  /** False when there is no such role. Throws RoleInUseError while an application requires it. */
  async delete(id: string): Promise<boolean> {
    const [rule] = await this.orm
      .select({ roleId: applicationRoles.roleId })
      .from(applicationRoles)
      .where(this.inRealm(applicationRoles, eq(applicationRoles.roleId, id)))
      .limit(1);
    if (rule) throw new RoleInUseError(id);
    const deleted = await this.orm
      .delete(roles)
      .where(this.inRealm(roles, eq(roles.id, id)))
      .returning({ id: roles.id });
    return deleted.length > 0;
  }

  // --- Who holds a role -------------------------------------------------------------------------------------------------

  /** Gives a person a role. Idempotent. The user and the role must both exist in this realm (checked by the composite keys). */
  async assign(userId: string, roleId: string): Promise<void> {
    await this.orm.insert(userRoles).values({ realmId: this.realmId, userId, roleId }).onConflictDoNothing();
  }

  async unassign(userId: string, roleId: string): Promise<boolean> {
    const removed = await this.orm
      .delete(userRoles)
      .where(this.inRealm(userRoles, eq(userRoles.userId, userId), eq(userRoles.roleId, roleId)))
      .returning({ roleId: userRoles.roleId });
    return removed.length > 0;
  }

  async rolesOfUser(userId: string): Promise<Role[]> {
    const rows = await this.orm
      .select({ role: roles })
      .from(userRoles)
      .innerJoin(roles, and(eq(roles.id, userRoles.roleId), eq(roles.realmId, userRoles.realmId)))
      .where(this.inRealm(userRoles, eq(userRoles.userId, userId)))
      .orderBy(asc(roles.name));
    return rows.map((row) => toRole(row.role));
  }

  async members(roleId: string, filter: RoleListFilter): Promise<{ userIds: string[]; total: number }> {
    const where = this.inRealm(userRoles, eq(userRoles.roleId, roleId));
    const rows = await this.orm
      .select({ userId: userRoles.userId })
      .from(userRoles)
      .where(where)
      .orderBy(asc(userRoles.createdAt), asc(userRoles.userId))
      .limit(filter.limit)
      .offset(filter.offset);
    const [counted] = await this.orm.select({ total: count() }).from(userRoles).where(where);
    return { userIds: rows.map((row) => row.userId), total: counted?.total ?? 0 };
  }

  // --- Which roles an application requires -------------------------------------------------------------------------------

  private appMatch = (app: Application) => eq(applicationRoles.clientRef, app.clientRef);

  /** The roles an application requires. Empty means it is open to everyone in the realm. */
  async requiredBy(app: Application): Promise<Role[]> {
    const rows = await this.orm
      .select({ role: roles })
      .from(applicationRoles)
      .innerJoin(roles, and(eq(roles.id, applicationRoles.roleId), eq(roles.realmId, applicationRoles.realmId)))
      .where(this.inRealm(applicationRoles, this.appMatch(app)))
      .orderBy(asc(roles.name));
    return rows.map((row) => toRole(row.role));
  }

  /**
   * Replaces the whole list, in one batch: a failure part-way must not leave the application with no rule, which is the
   * same as open to everyone. Throws UnknownRoleError if any id is not a role of this realm.
   */
  async setRequired(app: Application, roleIds: string[]): Promise<void> {
    const unique = [...new Set(roleIds)];
    if (unique.length > 0) {
      const found = await this.orm
        .select({ id: roles.id })
        .from(roles)
        .where(this.inRealm(roles, inArray(roles.id, unique)));
      if (found.length !== unique.length) throw new UnknownRoleError();
    }
    const clear = this.orm.delete(applicationRoles).where(this.inRealm(applicationRoles, this.appMatch(app)));
    if (unique.length === 0) {
      await clear;
      return;
    }
    await this.orm.batch([
      clear,
      this.orm.insert(applicationRoles).values(
        unique.map((roleId) => ({
          realmId: this.realmId,
          roleId,
          clientRef: app.clientRef,
        })),
      ),
    ]);
  }

  // --- What a role may do ------------------------------------------------------------------------------------------------

  async permissionsOfRole(roleId: string): Promise<string[]> {
    const rows = await this.orm
      .select({ permission: rolePermissions.permission })
      .from(rolePermissions)
      .where(this.inRealm(rolePermissions, eq(rolePermissions.roleId, roleId)))
      .orderBy(asc(rolePermissions.permission));
    return rows.map((row) => row.permission);
  }

  /** Replaces the role's permissions in one batch, so a failure part-way never leaves it half-granted. The role must exist. */
  async setPermissions(roleId: string, permissions: string[]): Promise<void> {
    const unique = [...new Set(permissions)];
    const clear = this.orm
      .delete(rolePermissions)
      .where(this.inRealm(rolePermissions, eq(rolePermissions.roleId, roleId)));
    if (unique.length === 0) {
      await clear;
      return;
    }
    await this.orm.batch([
      clear,
      this.orm
        .insert(rolePermissions)
        .values(unique.map((permission) => ({ realmId: this.realmId, roleId, permission }))),
    ]);
  }

  /**
   * What the named roles grant together, sorted and de-duplicated. Names that are not roles of this realm add nothing, so a
   * caller can never get permissions for a role that does not exist here.
   */
  async permissionsOfRoleNames(names: string[]): Promise<string[]> {
    if (names.length === 0) return [];
    const rows = await this.orm
      .selectDistinct({ permission: rolePermissions.permission })
      .from(rolePermissions)
      .innerJoin(roles, and(eq(roles.id, rolePermissions.roleId), eq(roles.realmId, rolePermissions.realmId)))
      .where(this.inRealm(rolePermissions, inArray(roles.name, names)))
      .orderBy(asc(rolePermissions.permission));
    return rows.map((row) => row.permission);
  }

  // --- The roles a service client holds itself -----------------------------------------------------------------------------

  /** The roles a service client's own token carries, by name. */
  async rolesOfClient(clientRef: string): Promise<Role[]> {
    const rows = await this.orm
      .select({ role: roles })
      .from(clientRoles)
      .innerJoin(roles, and(eq(roles.id, clientRoles.roleId), eq(roles.realmId, clientRoles.realmId)))
      .where(this.inRealm(clientRoles, eq(clientRoles.clientRef, clientRef)))
      .orderBy(asc(roles.name));
    return rows.map((row) => toRole(row.role));
  }

  /** The same for many clients at once, by client row id. One bound value however many ids: D1 allows 100 per statement. */
  async rolesOfClients(clientRefs: string[]): Promise<Map<string, Role[]>> {
    const rows = await this.orm
      .select({ clientRef: clientRoles.clientRef, role: roles })
      .from(clientRoles)
      .innerJoin(roles, and(eq(roles.id, clientRoles.roleId), eq(roles.realmId, clientRoles.realmId)))
      .where(
        this.inRealm(
          clientRoles,
          sql`${clientRoles.clientRef} IN (SELECT value FROM json_each(${JSON.stringify(clientRefs)}))`,
        ),
      )
      .orderBy(asc(roles.name));
    const byClient = new Map<string, Role[]>();
    for (const row of rows) byClient.set(row.clientRef, [...(byClient.get(row.clientRef) ?? []), toRole(row.role)]);
    return byClient;
  }

  /** Replaces the whole list in one batch. Throws UnknownRoleError if any id is not a role of this realm. */
  async setClientRoles(clientRef: string, roleIds: string[]): Promise<void> {
    const unique = [...new Set(roleIds)];
    if (unique.length > 0) {
      const found = await this.orm
        .select({ id: roles.id })
        .from(roles)
        .where(this.inRealm(roles, inArray(roles.id, unique)));
      if (found.length !== unique.length) throw new UnknownRoleError();
    }
    const clear = this.orm.delete(clientRoles).where(this.inRealm(clientRoles, eq(clientRoles.clientRef, clientRef)));
    if (unique.length === 0) {
      await clear;
      return;
    }
    await this.orm.batch([
      clear,
      this.orm.insert(clientRoles).values(unique.map((roleId) => ({ realmId: this.realmId, clientRef, roleId }))),
    ]);
  }

  /** Whether this person may use the application: it requires nothing, or they hold at least one of the roles it requires. */
  async mayUse(userId: string, app: Application): Promise<boolean> {
    const required = await this.orm
      .select({ roleId: applicationRoles.roleId })
      .from(applicationRoles)
      .where(this.inRealm(applicationRoles, this.appMatch(app)));
    if (required.length === 0) return true;
    const [held] = await this.orm
      .select({ roleId: userRoles.roleId })
      .from(userRoles)
      .where(
        this.inRealm(
          userRoles,
          eq(userRoles.userId, userId),
          inArray(
            userRoles.roleId,
            required.map((row) => row.roleId),
          ),
        ),
      )
      .limit(1);
    return Boolean(held);
  }
}
