import { describe, expect, it } from "vitest";

const sources = import.meta.glob("../../src/**/*.ts", { query: "?raw", import: "default", eager: true });
const files = Object.entries(sources).map(([path, source]) => ({ path: path.replace("../../src/", ""), source }));

const outside = (...allowed: string[]) =>
  files.filter(({ path }) => !allowed.some((prefix) => path.startsWith(prefix)));

describe("data access boundaries", () => {
  it("finds the source files", () => {
    expect(files.length).toBeGreaterThan(8);
    expect(files.some(({ path }) => path.startsWith("repositories/users"))).toBe(true);
  });

  it("only repositories run SQL", () => {
    for (const { path, source } of outside("repositories/")) {
      expect(source, `${path} must not run SQL; move it into a repository`).not.toMatch(/\.(prepare|batch|exec)\(/);
    }
  });

  it("only repositories and the scoping middleware read the DB binding", () => {
    for (const { path, source } of outside("repositories/", "middleware/")) {
      expect(source, `${path} must not use env.DB; use a repository from c.var`).not.toMatch(
        /\bDB\b\s*[.)\]]|\.DB\b|\{\s*DB\b/,
      );
    }
  });

  it("route handlers never read a realm id from the request", () => {
    for (const { path, source } of files.filter(({ path }) => /^routes\/(users|clients|oauth)/.test(path))) {
      expect(source, `${path} must take the realm from the URL via withRealmScope`).not.toMatch(/\.realmId\b|realm_id/);
    }
  });

  it("no way of signing in can finish without the second-factor decision", () => {
    const callers = files.filter(({ source }) => /\bfinishSignIn\(c\b/.test(source)).map(({ path }) => path);
    // continueSignIn decides whether a second factor applies; oauth-mfa has just checked one. Everything else calls continueSignIn.
    expect(callers.sort()).toEqual(["routes/oauth-mfa.ts", "sign-in/second-step.ts"]);
  });

  // Add each new realm-owned table here: its Drizzle table object (from repositories/schema.ts) and the one repository file
  // that may use it.
  const realmTables = {
    users: "repositories/users",
    clients: "repositories/clients",
    loginSessions: "repositories/login-sessions",
    authorizationCodes: "repositories/authorization-codes",
    signingKeys: "repositories/signing-keys",
    refreshTokens: "repositories/refresh-tokens",
    invitations: "repositories/invitations",
    passwordResets: "repositories/password-resets",
    setupLinks: "repositories/setup-links",
    emailCodes: "repositories/email-codes",
    auditEvents: "repositories/audit-events",
    mfaFactors: "repositories/mfa",
    mfaRecoveryCodes: "repositories/mfa",
    passkeys: "repositories/passkeys",
    ssoSessions: "repositories/sso-sessions",
    roles: "repositories/roles",
    userRoles: "repositories/roles",
    applicationRoles: "repositories/roles",
    clientRoles: "repositories/roles",
    rolePermissions: "repositories/roles",
    identityProviders: "repositories/identity-providers",
    federatedIdentities: "repositories/identity-providers",
    realmDomains: "repositories/realm-domains",
  };

  // The few unscoped reads of realm data, each named here on purpose. Discovery finds the realm from an email domain, so it
  // cannot be bound to a realm first; it answers only an active realm's name and display name.
  const crossRealmReaders: Record<string, string[]> = {
    realmDomains: ["repositories/realm-domain-lookup"],
  };

  /** The names a file imports from the schema module. */
  const schemaImports = (source: string) =>
    [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"(?:\.\/|\.\.\/repositories\/)schema"/g)].flatMap(([, names]) =>
      names
        .split(",")
        .map((name) => name.trim().split(/\s+as\s+/)[0])
        .filter(Boolean),
    );

  it("only repositories import the Drizzle schema or the driver", () => {
    for (const { path, source } of outside("repositories/")) {
      expect(source, `${path} must not import the schema; use a repository`).not.toMatch(
        /repositories\/schema|drizzle-orm/,
      );
    }
  });

  it.each(Object.entries(realmTables))("the %s table is used only by its scoped repository", (table, owner) => {
    expect(files.some(({ path }) => path.startsWith(owner))).toBe(true);
    for (const { path, source } of files.filter(
      ({ path }) =>
        path.startsWith("repositories/") &&
        !path.startsWith(owner) &&
        !(crossRealmReaders[table] ?? []).some((reader) => path.startsWith(reader)),
    )) {
      expect(schemaImports(source), `${path} must not use the ${table} table`).not.toContain(table);
    }
  });

  // Every query of realm data must go through inRealm(), which adds the realm filter. These read the source of each scoped
  // repository one statement at a time; the integration tests prove the filter actually isolates realms.
  const scopedFiles = () =>
    files.filter(({ path, source }) => path.startsWith("repositories/") && /extends ScopedRepository/.test(source));
  const statements = (source: string) => source.split(/;\s*\n/).filter((statement) => /this\.orm\b/.test(statement));

  it("every query in a scoped repository is filtered by inRealm", () => {
    expect(scopedFiles().length).toBeGreaterThanOrEqual(9);
    for (const { path, source } of scopedFiles()) {
      for (const statement of statements(source)) {
        const verb = /this\.orm\s*\.(select|update|delete|insert|batch)/.exec(statement)?.[1];
        if (!verb || verb === "batch") continue;
        if (verb === "insert") {
          expect(statement, `${path}: an insert must set realmId: this.realmId`).toMatch(/realmId:\s*this\.realmId/);
        } else {
          expect(
            statement,
            `${path}: ${verb} must be filtered with .where(this.inRealm(...)) or .where(this.filter(...)) or a where built from them`,
          ).toMatch(/\.where\(\s*(this\.(inRealm|filter)\(|where\))/);
        }
      }
    }
  });

  it("every realm-owned repository extends ScopedRepository", () => {
    for (const owner of Object.values(realmTables)) {
      const file = files.find(({ path }) => path.startsWith(owner))!;
      expect(file.source, `${file.path} must extend ScopedRepository`).toMatch(/extends ScopedRepository/);
    }
  });

  it("every repository class is named ...Repository", () => {
    for (const { path, source } of files.filter(({ path }) => path.startsWith("repositories/"))) {
      for (const [, name] of source.matchAll(/^export (?:abstract )?class (\w+)/gm)) {
        if (name.endsWith("Error")) continue; // error types thrown by a repository live beside it
        expect(name, `${path}: rename the class to end in Repository`).toMatch(/Repository$/);
      }
    }
  });

  // Naming: the suffix says what a thing is, so a reader can tell a schema from a repository from a router by its name.
  it("every exported value in schemas/ is a ...Schema (or a ...Response helper)", () => {
    for (const { path, source } of files.filter(({ path }) => path.startsWith("schemas/"))) {
      for (const [, name] of source.matchAll(/^export const (\w+)/gm)) {
        expect(name, `${path}: rename ${name} to end in Schema`).toMatch(/(Schema|Response)$/);
      }
    }
  });

  it("every router exported from routes/ is named ...Routes", () => {
    for (const { path, source } of files.filter(({ path }) => path.startsWith("routes/"))) {
      for (const [, name] of source.matchAll(/^export const (\w+)/gm)) {
        if (/^[A-Z_]+$/.test(name)) continue; // constants such as HEALTH_PATH
        expect(name, `${path}: rename ${name} to end in Routes`).toMatch(/Routes$/);
      }
    }
  });

  it("OpenAPI route definitions live in contract/, handlers in routes/", () => {
    for (const { path, source } of files) {
      const defines = /\bcreateRoute\(/.test(source);
      if (path.startsWith("contract/")) continue;
      expect(defines, `${path} must not call createRoute; define the route in contract/`).toBe(false);
    }
    for (const { path, source } of files.filter(
      ({ path }) => path.startsWith("contract/") && path !== "contract/common.ts",
    )) {
      for (const [, name] of source.matchAll(/^export const (\w+) = createRoute/gm)) {
        expect(name, `${path}: rename ${name} to end in Route`).toMatch(/Route$/);
      }
    }
  });
});
