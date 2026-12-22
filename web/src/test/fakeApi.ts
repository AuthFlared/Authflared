import type { components } from "@/api/schema";

export type ApiRealm = components["schemas"]["Realm"];
export type ApiUser = components["schemas"]["User"];
export type ApiClient = components["schemas"]["Client"];
export type ApiAuditEvent = components["schemas"]["AuditEvent"];
export type ApiRole = components["schemas"]["Role"];
export type ApiProvider = components["schemas"]["IdentityProvider"];
export type ApiSigningKey = components["schemas"]["SigningKey"];
export type ApiSession = components["schemas"]["Session"];
export type Call = { method: string; path: string; body?: Record<string, unknown> };

export const fakeRealm = (name: string, displayName: string, overrides: Partial<ApiRealm> = {}): ApiRealm => ({
  id: crypto.randomUUID(),
  name,
  displayName,
  status: "active",
  logoUrl: null,
  accentColor: null,
  branding: null,
  requireMfa: false,
  passwordMinLength: 12,
  loginMethods: ["password"],
  sessionIdleTimeout: 1800,
  sessionMaxLifetime: 28800,
  accessTokenTtl: 900,
  refreshTokenTtl: 2_592_000,
  refreshTokenRotation: true,
  signingKeyRotationDays: null,
  createdAt: "2026-10-01T09:00:00.000Z",
  updatedAt: "2026-10-01T09:00:00.000Z",
  ...overrides,
});

let keyCount = 0;
export const fakeSigningKey = (status: ApiSigningKey["status"]): ApiSigningKey => ({
  id: `key-${++keyCount}`.padEnd(43, "x"),
  status,
  createdAt: "2026-10-01T09:00:00.000Z",
  signsFrom: "2026-10-01T09:00:00.000Z",
  signsUntil: null,
  removedAt: null,
});

export const fakeUser = (
  realmId: string,
  email: string,
  displayName: string,
  overrides: Partial<ApiUser> = {},
): ApiUser => ({
  id: crypto.randomUUID(),
  realmId,
  email,
  emailVerified: true,
  displayName,
  status: "active",
  mfaEnrolled: false,
  hasPassword: true,
  lastActiveAt: "2026-10-11T08:00:00.000Z",
  attributes: {},
  createdAt: "2026-10-01T09:00:00.000Z",
  updatedAt: "2026-10-01T09:00:00.000Z",
  ...overrides,
});

export const fakeClient = (
  realmId: string,
  clientId: string,
  name: string,
  overrides: Partial<ApiClient> = {},
): ApiClient => ({
  id: crypto.randomUUID(),
  realmId,
  clientId,
  name,
  description: null,
  protocol: "oidc",
  type: "confidential",
  status: "enabled",
  redirectUris: ["https://app.acme.co/callback"],
  grantTypes: ["authorization_code", "refresh_token"],
  requirePkce: true,
  branding: null,
  hasSecret: true,
  secretLast4: "a1b2",
  secretRotatedAt: "2026-10-01T09:00:00.000Z",
  createdAt: "2026-10-01T09:00:00.000Z",
  updatedAt: "2026-10-01T09:00:00.000Z",
  ...overrides,
});

export const fakeEvent = (overrides: Partial<ApiAuditEvent> = {}): ApiAuditEvent => ({
  id: crypto.randomUUID(),
  occurredAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  category: "authentication",
  type: "login",
  outcome: "success",
  reason: null,
  actorId: null,
  actorEmail: "mia.chen@acme.co",
  clientId: "acme-dashboard-web",
  targetType: null,
  targetId: null,
  targetLabel: null,
  ip: "203.0.113.7",
  country: "IN",
  userAgent: "Mozilla/5.0 (Macintosh) Chrome/130",
  details: {},
  ...overrides,
});

/** The events the tests start with: two sign-ins (one failed) and an admin change, in the production realm. Newest first. */
export const defaultEvents = (): ApiAuditEvent[] => [
  fakeEvent({
    type: "user.create",
    category: "admin",
    actorEmail: "admin@example.com",
    clientId: null,
    targetType: "user",
    targetLabel: "taylor.kim@acme.co",
    ip: "198.51.100.9",
    country: "AE",
    userAgent: "AdminBrowser/1.0",
    occurredAt: new Date(Date.now() - 60_000).toISOString(),
  }),
  fakeEvent({
    outcome: "failure",
    reason: "wrong_password",
    actorEmail: "sam.rivera@acme.co",
    ip: "192.0.2.44",
    country: "US",
    occurredAt: new Date(Date.now() - 10 * 60_000).toISOString(),
  }),
  fakeEvent({ occurredAt: new Date(Date.now() - 30 * 60_000).toISOString() }),
];

/** The clients the tests start with: three in production, one in staging, none in sandbox. */
export const defaultClients = (realms: ApiRealm[]): ApiClient[] => {
  const id = (name: string) => realms.find((realm) => realm.name === name)?.id ?? "";
  const prod = id("acme-production"),
    staging = id("acme-staging");
  return [
    fakeClient(prod, "acme-dashboard-web", "acme-dashboard", {
      description: "Customer dashboard",
      createdAt: "2026-10-03T09:00:00.000Z",
    }),
    fakeClient(prod, "developer-portal", "developer-portal", {
      type: "public",
      hasSecret: false,
      secretLast4: null,
      secretRotatedAt: null,
      createdAt: "2026-10-02T09:00:00.000Z",
    }),
    fakeClient(prod, "support-center-prod", "support-center", {
      protocol: "oauth2",
      grantTypes: ["authorization_code"],
      createdAt: "2026-10-01T09:00:00.000Z",
    }),
    fakeClient(staging, "acme-dashboard-web", "acme-dashboard (staging)"),
  ];
};

/** The users the tests start with: four in production, two in staging, none in sandbox. */
export const defaultUsers = (realms: ApiRealm[]): ApiUser[] => {
  const id = (name: string) => realms.find((realm) => realm.name === name)?.id ?? "";
  const prod = id("acme-production"),
    staging = id("acme-staging");
  return [
    fakeUser(prod, "mia.chen@acme.co", "Mia Chen", { mfaEnrolled: true, createdAt: "2026-10-01T09:04:00.000Z" }),
    fakeUser(prod, "alex.morgan@acme.co", "Alex Morgan", { mfaEnrolled: true, createdAt: "2026-10-01T09:03:00.000Z" }),
    fakeUser(prod, "sam.rivera@acme.co", "Sam Rivera", { createdAt: "2026-10-01T09:02:00.000Z" }),
    fakeUser(prod, "taylor.kim@acme.co", "Taylor Kim", {
      status: "invited",
      mfaEnrolled: true,
      hasPassword: false,
      lastActiveAt: null,
      createdAt: "2026-10-01T09:01:00.000Z",
    }),
    fakeUser(staging, "mia.chen@acme.co", "Mia Chen (staging)"),
    fakeUser(staging, "qa.bot@acme.co", "QA Bot"),
  ];
};

export const defaultRealms = () => [
  fakeRealm("acme-production", "Production realm", { requireMfa: true }),
  fakeRealm("acme-staging", "Staging realm"),
  fakeRealm("acme-sandbox", "Sandbox realm"),
];

const NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const error = (status: number, code: string, message: string, issues?: { path: string; message: string }[]) =>
  Response.json({ error: { code, message, ...(issues ? { issues } : {}) } }, { status });

/** An in-memory stand-in for the Worker's API. Mirrors its routes, status codes, and error shapes. */
export function createFakeApi(
  initial: ApiRealm[] = defaultRealms(),
  options: {
    failRealms?: "http" | "network";
    users?: ApiUser[];
    failUsers?: "http";
    clients?: ApiClient[];
    failClients?: "http";
    events?: ApiAuditEvent[];
    failEvents?: "http";
    roles?: ApiRole[];
    sessions?: ApiSession[];
  } = {},
) {
  const realms = [...initial];
  const clients = options.clients ? [...options.clients] : defaultClients(initial);
  let failClients = options.failClients;
  const users = options.users ? [...options.users] : defaultUsers(initial);
  let failUsers = options.failUsers;
  const events = options.events ? [...options.events] : defaultEvents();
  const eventQueries: string[] = []; // the query string of every events list request
  const roles: ApiRole[] = options.roles ? [...options.roles] : [];
  let signingKeys: ApiSigningKey[] = [fakeSigningKey("signing")];
  const sessions: ApiSession[] = options.sessions ? [...options.sessions] : [];
  const providers: ApiProvider[] = [];
  const userRoleIds = new Map<string, Set<string>>(); // user id -> role ids
  const clientRoleIds = new Map<string, string[]>(); // client row id -> role ids a person needs to sign in
  const serviceRoleIds = new Map<string, string[]>(); // service client row id -> role ids its own token carries
  const serviceScopeNames = new Map<string, string[]>(); // client row id -> allowed service scopes
  const permissionsByRole = new Map<string, string[]>(); // role id -> permissions
  const calls: Call[] = [];
  let failRealms = options.failRealms;

  const handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const method = request.method;
    // Some POSTs (reset-mfa) have no body, so a missing or empty body is not an error.
    const body =
      method === "POST" || method === "PATCH" || method === "PUT"
        ? ((await request.json().catch(() => undefined)) as Record<string, unknown> | undefined)
        : undefined;
    calls.push({ method, path: url.pathname, body });

    const upload = url.pathname.match(/^\/api\/realms\/([^/]+)\/branding\/images$/);
    if (upload && method === "POST")
      return Response.json({ url: `/realms/${upload[1]}/branding/${"a".repeat(64)}.png` }, { status: 201 });
    if (url.pathname === "/api/health") return Response.json({ status: "ok", environment: "test" });
    if (url.pathname === "/api/version")
      return Response.json({
        version: "0.1.0",
        latest: "0.1.0",
        updateAvailable: false,
        securityUpdate: false,
        releaseUrl: "https://github.com/Authflared/Authflared/releases/tag/v0.1.0",
      });
    if (url.pathname === "/api/me") return Response.json(fakeUser("master-realm", "jordan@acme.co", "Jordan Davis"));
    if (url.pathname.startsWith("/api/realms") && failRealms === "network") throw new TypeError("Failed to fetch");
    if (url.pathname.startsWith("/api/realms") && failRealms === "http")
      return error(500, "internal_error", "The server had a problem.");

    if (url.pathname === "/api/realms") {
      if (method === "GET") {
        const limit = Number(url.searchParams.get("limit") ?? 50);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        return Response.json({ realms: realms.slice(offset, offset + limit), total: realms.length });
      }
      if (method === "POST") {
        const name = String(body?.name ?? "");
        if (!NAME.test(name))
          return error(422, "validation_error", "The request is invalid.", [
            {
              path: "name",
              message: "Use 3 to 63 lowercase letters, numbers, or hyphens, not starting or ending with a hyphen.",
            },
          ]);
        if (realms.some((realm) => realm.name === name))
          return error(409, "realm_exists", `A realm named "${name}" already exists.`);
        const created = fakeRealm(name, String(body?.displayName ?? name), body as Partial<ApiRealm>);
        realms.push(created);
        return Response.json(created, { status: 201 });
      }
    }

    const scopedSessions = url.pathname.match(/^\/api\/realms\/([^/]+)\/sessions(?:\/([^/]+))?$/);
    if (scopedSessions) {
      const [, realmName, sessionId] = scopedSessions;
      if (!realms.some((item) => item.name === realmName))
        return error(404, "realm_not_found", `Realm "${realmName}" does not exist.`);
      if (!sessionId) {
        const limit = Number(url.searchParams.get("limit") ?? 50);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        return Response.json({ sessions: sessions.slice(offset, offset + limit), total: sessions.length });
      }
      const index = sessions.findIndex((item) => item.id === sessionId);
      if (index === -1) return error(404, "session_not_found", `Session "${sessionId}" does not exist in this realm.`);
      sessions.splice(index, 1);
      return new Response(null, { status: 204 });
    }

    const scopedKeys = url.pathname.match(/^\/api\/realms\/[^/]+\/signing-keys(?:\/(rotate|replace))?$/);
    if (scopedKeys) {
      if (!scopedKeys[1]) return Response.json({ signingKeys, total: signingKeys.length });
      if (scopedKeys[1] === "replace") {
        signingKeys = [fakeSigningKey("signing")];
        return Response.json(signingKeys[0], { status: 201 });
      }
      if (signingKeys.some((key) => key.status === "waiting"))
        return error(409, "rotation_in_progress", "A new key is already waiting to take over.");
      const ends = { signsUntil: "2026-10-01T10:00:00.000Z", removedAt: "2026-10-02T11:00:00.000Z" };
      const next = fakeSigningKey("waiting");
      signingKeys = [next, ...signingKeys.map((key) => ({ ...key, ...ends }))];
      return Response.json(next, { status: 201 });
    }

    const scopedRoles = url.pathname.match(
      /^\/api\/realms\/([^/]+)\/(?:roles(?:\/([^/]+)(?:\/(members|permissions))?)?|users\/([^/]+)\/roles(?:\/([^/]+))?|clients\/([^/]+)\/roles|clients\/([^/]+)\/service-roles)$/,
    );
    if (scopedRoles) return handleRoles(scopedRoles, method, url, body);

    const scopedProviders = url.pathname.match(/^\/api\/realms\/([^/]+)\/identity-providers(?:\/([^/]+))?$/);
    if (scopedProviders) return handleProviders(scopedProviders[1], scopedProviders[2], method, url, body);

    const scopedEvents = url.pathname.match(/^\/api\/realms\/([^/]+)\/events(\/summary)?$/);
    if (scopedEvents) return handleEvents(scopedEvents[1], Boolean(scopedEvents[2]), url);

    const serviceScopesRoute = url.pathname.match(/^\/api\/realms\/([^/]+)\/clients\/([^/]+)\/service-scopes$/);
    if (serviceScopesRoute) {
      const [, realmName, clientId] = serviceScopesRoute;
      const realm = realms.find((item) => item.name === realmName);
      const client = clients.find((item) => item.id === clientId && item.realmId === realm?.id);
      if (!realm || !client)
        return error(404, "client_not_found", `Client "${clientId}" does not exist in this realm.`);
      if (method === "PUT") {
        const asked = (body?.scopes as string[] | undefined) ?? [];
        const allowed =
          realmName === "master"
            ? ["admin:service-clients"]
            : ["users:invite", "users:reset_password", "permissions:read"];
        const unknown = asked.filter((scope) => !allowed.includes(scope));
        if (unknown.length > 0)
          return error(422, "validation_error", "The request is invalid.", [
            { path: "scopes", message: `Not an allowed scope here: ${unknown.join(", ")}.` },
          ]);
        serviceScopeNames.set(clientId, asked);
      }
      return Response.json({ scopes: serviceScopeNames.get(clientId) ?? [] });
    }

    const accountsOf = url.pathname.match(/^\/api\/realms\/([^/]+)\/service-accounts$/);
    if (accountsOf) {
      const list = await handleClients(
        accountsOf[1],
        undefined,
        false,
        "GET",
        new URL(`${url.href}&kind=service`),
      ).json();
      const { clients: found, total } = list as { clients: ApiClient[]; total: number };
      const serviceAccounts = found.map((client) => ({
        client,
        scopes: serviceScopeNames.get(client.id) ?? [],
        roles: (serviceRoleIds.get(client.id) ?? []).map((id) => {
          const role = roles.find((item) => item.id === id)!;
          return { id, name: role.name };
        }),
      }));
      return Response.json({ serviceAccounts, total });
    }

    const scopedClients = url.pathname.match(/^\/api\/realms\/([^/]+)\/clients(?:\/([^/]+))?(\/rotate-secret)?$/);
    if (scopedClients)
      return handleClients(scopedClients[1], scopedClients[2], Boolean(scopedClients[3]), method, url, body);

    const scoped = url.pathname.match(/^\/api\/realms\/([^/]+)\/users(?:\/([^/]+))?(\/reset-mfa|\/password)?$/);
    if (scoped) return handleUsers(scoped[1], scoped[2], scoped[3], method, url, body);

    const match = url.pathname.match(/^\/api\/realms\/([^/]+)$/);
    if (match) {
      const index = realms.findIndex((realm) => realm.name === match[1]);
      if (index === -1) return error(404, "realm_not_found", `Realm "${match[1]}" does not exist.`);
      if (method === "GET") return Response.json(realms[index]);
      if (method === "DELETE") {
        realms.splice(index, 1);
        return new Response(null, { status: 204 });
      }
      if (method === "PATCH") {
        const next = { ...realms[index], ...body, updatedAt: new Date().toISOString() } as ApiRealm;
        if (next.sessionIdleTimeout > next.sessionMaxLifetime)
          return error(422, "validation_error", "The request is invalid.", [
            {
              path: "sessionIdleTimeout",
              message: "The idle timeout cannot be longer than the maximum session lifetime.",
            },
          ]);
        realms[index] = next;
        return Response.json(next);
      }
    }
    return error(404, "not_found", "No such API route.");
  };

  // Events belong to the production realm in these tests; every other realm has none.
  function handleEvents(realmName: string, summary: boolean, url: URL): Response {
    const realm = realms.find((item) => item.name === realmName);
    if (!realm) return error(404, "realm_not_found", `Realm "${realmName}" does not exist.`);
    if (options.failEvents === "http") return error(500, "internal_error", "The server had a problem.");
    const all = realmName === "acme-production" ? events : [];
    if (!summary) eventQueries.push(url.search);
    if (summary)
      return Response.json({
        total: all.length,
        succeeded: all.filter((e) => e.outcome === "success").length,
        failed: all.filter((e) => e.outcome === "failure").length,
        uniqueIps: new Set(all.map((e) => e.ip)).size,
      });
    const search = (url.searchParams.get("search") ?? "").toLowerCase();
    const outcome = url.searchParams.get("outcome");
    const category = url.searchParams.get("category");
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const matching = all.filter(
      (e) =>
        (!outcome || e.outcome === outcome) &&
        (!category || e.category === category) &&
        (!search ||
          [e.actorEmail, e.clientId, e.targetLabel, e.ip, e.type, e.reason].some((field) =>
            field?.toLowerCase().includes(search),
          )),
    );
    return Response.json({ events: matching.slice(offset, offset + limit), total: matching.length });
  }

  // Every lookup below filters on the realm from the URL, exactly as the Worker's UserRepository does.
  function handleUsers(
    realmName: string,
    idOrSummary: string | undefined,
    action: string | undefined,
    method: string,
    url: URL,
    body?: Record<string, unknown>,
  ): Response {
    const realm = realms.find((item) => item.name === realmName);
    if (!realm) return error(404, "realm_not_found", `Realm "${realmName}" does not exist.`);
    if (failUsers === "http") return error(500, "internal_error", "The server had a problem.");
    const inRealm = () => users.filter((user) => user.realmId === realm.id);
    const notFound = (id: string) => error(404, "user_not_found", `User "${id}" does not exist in this realm.`);

    if (!idOrSummary) {
      if (method === "GET") {
        const search = (url.searchParams.get("search") ?? "").toLowerCase();
        const status = url.searchParams.get("status");
        const limit = Number(url.searchParams.get("limit") ?? 50);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const matching = inRealm()
          .filter(
            (user) =>
              (!status || user.status === status) &&
              (!search || user.email.includes(search) || user.displayName.toLowerCase().includes(search)),
          )
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return Response.json({ users: matching.slice(offset, offset + limit), total: matching.length });
      }
      if (method === "POST") {
        const email = String(body?.email ?? "")
          .trim()
          .toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))
          return error(422, "validation_error", "The request is invalid.", [
            { path: "email", message: "Invalid email address" },
          ]);
        if ("realmId" in (body ?? {}))
          return error(422, "validation_error", "The request is invalid.", [
            { path: "", message: 'Unrecognized key: "realmId"' },
          ]);
        if (inRealm().some((user) => user.email === email))
          return error(409, "user_exists", `A user with the email "${email}" already exists in this realm.`);
        const created = fakeUser(realm.id, email, String(body?.displayName || email.split("@")[0]), {
          status: "invited",
          emailVerified: Boolean(body?.emailVerified),
          lastActiveAt: null,
          hasPassword: false,
          createdAt: new Date().toISOString(),
        });
        users.push(created);
        return Response.json(created, { status: 201 });
      }
    }
    if (idOrSummary === "summary" && method === "GET") {
      const all = inRealm();
      return Response.json({
        total: all.length,
        active: all.filter((u) => u.status === "active").length,
        invited: all.filter((u) => u.status === "invited").length,
        disabled: all.filter((u) => u.status === "disabled").length,
        mfaEnrolled: all.filter((u) => u.mfaEnrolled).length,
      });
    }
    const index = users.findIndex((user) => user.id === idOrSummary && user.realmId === realm.id);
    if (index === -1) return notFound(String(idOrSummary));
    if (action === "/password" && method === "POST") {
      const password = String((body as { password?: unknown } | undefined)?.password ?? "");
      if (password.length < realm.passwordMinLength)
        return error(422, "validation_error", "The request is invalid.", [
          { path: "password", message: `Use at least ${realm.passwordMinLength} characters.` },
        ]);
      users[index] = { ...users[index], hasPassword: true };
      return new Response(null, { status: 204 });
    }
    if (action === "/reset-mfa" && method === "POST") {
      users[index] = { ...users[index], mfaEnrolled: false };
      return Response.json(users[index]);
    }
    if (method === "GET") return Response.json(users[index]);
    if (method === "DELETE") {
      users.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH") {
      const email = body?.email === undefined ? undefined : String(body.email).trim().toLowerCase();
      if (email && inRealm().some((user) => user.email === email && user.id !== users[index].id))
        return error(409, "user_exists", `A user with the email "${email}" already exists in this realm.`);
      users[index] = {
        ...users[index],
        ...body,
        ...(email ? { email } : {}),
        updatedAt: new Date().toISOString(),
      } as ApiUser;
      return Response.json(users[index]);
    }
    return error(404, "not_found", "No such API route.");
  }

  const newSecret = () =>
    `afs_${Array.from({ length: 43 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]).join("")}`;
  const REDIRECT = /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)([:/]|$))[^#*]*$/;

  // The same cross-field rules as the Worker's domain/client-rules.ts.
  const ruleIssues = (state: Pick<ApiClient, "type" | "redirectUris" | "grantTypes" | "requirePkce">) => {
    const issues: { path: string; message: string }[] = [];
    if (state.grantTypes.length === 0) issues.push({ path: "grantTypes", message: "Choose at least one grant type." });
    if (state.grantTypes.includes("refresh_token") && !state.grantTypes.includes("authorization_code"))
      issues.push({ path: "grantTypes", message: "The refresh token grant needs the authorization code grant." });
    if (state.grantTypes.includes("authorization_code") && state.redirectUris.length === 0)
      issues.push({
        path: "redirectUris",
        message: "Add at least one redirect URI to use the authorization code grant.",
      });
    if (state.type === "public" && state.grantTypes.includes("client_credentials"))
      issues.push({ path: "grantTypes", message: "Public clients cannot use the client credentials grant." });
    if (state.type === "public" && !state.requirePkce)
      issues.push({ path: "requirePkce", message: "Public clients must require PKCE." });
    return issues;
  };

  const ofKind = (client: ApiClient, url: URL) => {
    const kind = url.searchParams.get("kind");
    const service = client.type === "confidential" && client.grantTypes.join() === "client_credentials";
    return !kind || (kind === "service") === service;
  };

  // Every lookup below filters on the realm from the URL, exactly as the Worker's ClientRepository does.
  function handleClients(
    realmName: string,
    idOrSummary: string | undefined,
    rotate: boolean,
    method: string,
    url: URL,
    body?: Record<string, unknown>,
  ): Response {
    const realm = realms.find((item) => item.name === realmName);
    if (!realm) return error(404, "realm_not_found", `Realm "${realmName}" does not exist.`);
    if (failClients === "http") return error(500, "internal_error", "The server had a problem.");
    const inRealm = () => clients.filter((client) => client.realmId === realm.id);
    const invalid = (issues: { path: string; message: string }[]) =>
      error(422, "validation_error", "The request is invalid.", issues);

    if (!idOrSummary) {
      if (method === "GET") {
        const search = (url.searchParams.get("search") ?? "").toLowerCase();
        const status = url.searchParams.get("status");
        const protocol = url.searchParams.get("protocol");
        const limit = Number(url.searchParams.get("limit") ?? 50);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const matching = inRealm()
          .filter(
            (client) =>
              (!status || client.status === status) &&
              (!protocol || client.protocol === protocol) &&
              ofKind(client, url) &&
              (!search || client.clientId.includes(search) || client.name.toLowerCase().includes(search)),
          )
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return Response.json({ clients: matching.slice(offset, offset + limit), total: matching.length });
      }
      if (method === "POST") {
        const input = body ?? {};
        if ("realmId" in input) return invalid([{ path: "", message: 'Unrecognized key: "realmId"' }]);
        const clientId = String(input.clientId ?? "");
        if (!NAME.test(clientId))
          return invalid([
            {
              path: "clientId",
              message: "Use 3 to 100 lowercase letters, numbers, or hyphens, not starting or ending with a hyphen.",
            },
          ]);
        const redirectUris = (input.redirectUris as string[] | undefined) ?? [];
        const bad = redirectUris.findIndex((uri) => !REDIRECT.test(uri));
        if (bad !== -1)
          return invalid([
            {
              path: `redirectUris.${bad}`,
              message: "Use an https:// URL (http:// is allowed for localhost), without a #fragment or wildcard.",
            },
          ]);
        const state = {
          type: (input.type as ApiClient["type"]) ?? "confidential",
          redirectUris,
          grantTypes: (input.grantTypes as ApiClient["grantTypes"]) ?? ["authorization_code", "refresh_token"],
          requirePkce: (input.requirePkce as boolean) ?? true,
        };
        const issues = ruleIssues(state);
        if (issues.length) return invalid(issues);
        if (inRealm().some((client) => client.clientId === clientId))
          return error(409, "client_exists", `A client with the ID "${clientId}" already exists in this realm.`);
        const secret = state.type === "confidential" ? newSecret() : null;
        const created = fakeClient(realm.id, clientId, String(input.name ?? clientId), {
          description: (input.description as string | undefined) ?? null,
          protocol: (input.protocol as ApiClient["protocol"]) ?? "oidc",
          status: (input.status as ApiClient["status"]) ?? "enabled",
          ...state,
          hasSecret: secret !== null,
          secretLast4: secret?.slice(-4) ?? null,
          secretRotatedAt: secret ? new Date().toISOString() : null,
          createdAt: new Date().toISOString(),
        });
        clients.push(created);
        return Response.json({ client: created, secret }, { status: 201 });
      }
    }
    if (idOrSummary === "summary" && method === "GET") {
      const all = inRealm().filter((client) => ofKind(client, url));
      return Response.json({
        total: all.length,
        enabled: all.filter((c) => c.status === "enabled").length,
        disabled: all.filter((c) => c.status === "disabled").length,
        oidc: all.filter((c) => c.protocol === "oidc").length,
        confidential: all.filter((c) => c.type === "confidential").length,
      });
    }
    const index = clients.findIndex((client) => client.id === idOrSummary && client.realmId === realm.id);
    if (index === -1) return error(404, "client_not_found", `Client "${idOrSummary}" does not exist in this realm.`);
    if (rotate && method === "POST") {
      if (clients[index].type === "public")
        return invalid([{ path: "type", message: "Public clients do not have a secret." }]);
      const secret = newSecret();
      clients[index] = {
        ...clients[index],
        hasSecret: true,
        secretLast4: secret.slice(-4),
        secretRotatedAt: new Date().toISOString(),
      };
      return Response.json({ client: clients[index], secret });
    }
    if (method === "GET") return Response.json(clients[index]);
    if (method === "DELETE") {
      clients.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH") {
      const patch = body ?? {};
      if (["clientId", "protocol", "type", "realmId"].some((key) => key in patch))
        return invalid([{ path: "", message: "Unrecognized key" }]);
      const next = { ...clients[index], ...patch, updatedAt: new Date().toISOString() } as ApiClient;
      const issues = ruleIssues(next);
      if (issues.length) return invalid(issues);
      clients[index] = next;
      return Response.json(next);
    }
    return error(404, "not_found", "No such API route.");
  }

  function handleRoles(match: RegExpMatchArray, method: string, url: URL, body?: Record<string, unknown>): Response {
    const [, realmName, roleId, roleSub, userId, userRoleId, requiredClientId, heldClientId] = match;
    // /clients/{id}/roles is who may SIGN IN to an application; /clients/{id}/service-roles is what a service client's own token carries.
    const clientId = requiredClientId ?? heldClientId;
    const store = heldClientId ? serviceRoleIds : clientRoleIds;
    const realm = realms.find((item) => item.name === realmName);
    if (!realm) return error(404, "realm_not_found", `Realm "${realmName}" does not exist.`);
    const inRealm = () => roles.filter((role) => role.realmId === realm.id);
    const named = (id: string) => inRealm().find((role) => role.id === id);
    if (clientId) {
      const client = clients.find((item) => item.id === clientId && item.realmId === realm.id);
      if (!client) return error(404, "client_not_found", `Client "${clientId}" does not exist in this realm.`);
      if (method === "PUT") {
        const ids = (body?.roleIds as string[] | undefined) ?? [];
        if (ids.some((id) => !named(id)))
          return error(422, "validation_error", "The request is invalid.", [
            { path: "roleIds", message: "Every id must be a role of this realm." },
          ]);
        store.set(clientId, ids);
      }
      return Response.json({ roles: (store.get(clientId) ?? []).map((id) => named(id)!) });
    }
    if (userId) {
      const user = users.find((item) => item.id === userId && item.realmId === realm.id);
      if (!user) return error(404, "user_not_found", `User "${userId}" does not exist in this realm.`);
      const held = userRoleIds.get(userId) ?? new Set<string>();
      if (userRoleId) {
        if (!named(userRoleId))
          return error(404, "role_not_found", `Role "${userRoleId}" does not exist in this realm.`);
        if (method === "PUT") held.add(userRoleId);
        if (method === "DELETE") held.delete(userRoleId);
        userRoleIds.set(userId, held);
        return new Response(null, { status: 204 });
      }
      return Response.json({ roles: [...held].map((id) => named(id)!) });
    }
    if (!roleId) {
      if (method === "POST") {
        const name = String(body?.name ?? "");
        if (!/^[a-z0-9][a-z0-9._-]*$/.test(name))
          return error(422, "validation_error", "The request is invalid.", [
            { path: "name", message: "Use lowercase letters, numbers, dots, hyphens and underscores." },
          ]);
        if (inRealm().some((role) => role.name === name))
          return error(409, "role_exists", `A role named "${name}" already exists in this realm.`);
        const now = new Date().toISOString();
        const created: ApiRole = {
          id: crypto.randomUUID(),
          realmId: realm.id,
          name,
          description: (body?.description as string | undefined) ?? null,
          createdAt: now,
          updatedAt: now,
        };
        roles.push(created);
        return Response.json(created, { status: 201 });
      }
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const all = inRealm();
      return Response.json({ roles: all.slice(offset, offset + limit), total: all.length });
    }
    const role = named(roleId);
    if (!role) return error(404, "role_not_found", `Role "${roleId}" does not exist in this realm.`);
    if (roleSub === "members") {
      const ids = users.filter((user) => userRoleIds.get(user.id)?.has(roleId)).map((user) => user.id);
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      return Response.json({ userIds: ids.slice(offset, offset + limit), total: ids.length });
    }
    if (roleSub === "permissions") {
      if (method === "PUT") {
        const list = (body?.permissions as string[] | undefined) ?? [];
        const bad = list.find((item) => !/^(\*|[a-z0-9][a-z0-9._:*/-]*)$/.test(item) || item.length > 128);
        if (bad || list.length > 200)
          return error(422, "validation_error", "The request is invalid.", [
            { path: "permissions", message: "Use lowercase letters, numbers and . _ : * / -." },
          ]);
        permissionsByRole.set(roleId, [...new Set(list)].sort());
      }
      return Response.json({ permissions: permissionsByRole.get(roleId) ?? [] });
    }
    if (method === "PATCH") {
      role.description = (body?.description as string | null | undefined) ?? null;
      return Response.json(role);
    }
    if (method === "DELETE") {
      if ([...clientRoleIds.values()].some((ids) => ids.includes(roleId)))
        return error(409, "role_in_use", "An application still requires this role.");
      roles.splice(roles.indexOf(role), 1);
      return new Response(null, { status: 204 });
    }
    return Response.json(role);
  }

  /** Identity providers: the same shape the Worker returns, with the secret kept out of it. */
  function handleProviders(
    realmName: string,
    id: string | undefined,
    method: string,
    url: URL,
    body: Record<string, unknown> | undefined,
  ) {
    const realm = realms.find((item) => item.name === realmName);
    if (!realm) return error(404, "realm_not_found", `Realm "${realmName}" does not exist.`);
    const mine = () => providers.filter((provider) => provider.realmId === realm.id);
    const redirectUri = `${url.origin}/realms/${realm.name}/oauth/idp/callback`;
    if (!id) {
      if (method === "POST") {
        if (mine().some((provider) => provider.alias === body?.alias))
          return error(
            409,
            "identity_provider_exists",
            `An identity provider "${String(body?.alias)}" already exists in this realm.`,
          );
        const now = new Date().toISOString();
        const created: ApiProvider = {
          id: crypto.randomUUID(),
          realmId: realm.id,
          alias: String(body?.alias),
          displayName: String(body?.displayName),
          issuer: String(body?.issuer),
          clientId: String(body?.clientId),
          hasClientSecret: true,
          scopes: String(body?.scopes ?? "openid email profile"),
          status: (body?.status as ApiProvider["status"] | undefined) ?? "enabled",
          allowSignUp: Boolean(body?.allowSignUp),
          linkedUsers: 0,
          redirectUri,
          createdAt: now,
          updatedAt: now,
        };
        providers.push(created);
        return Response.json(created, { status: 201 });
      }
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      return Response.json({ providers: mine().slice(offset, offset + limit), total: mine().length });
    }
    const provider = mine().find((item) => item.id === id);
    if (!provider)
      return error(404, "identity_provider_not_found", `Identity provider "${id}" does not exist in this realm.`);
    if (method === "PATCH") {
      const { clientSecret: _secret, ...patch } = body ?? {};
      Object.assign(provider, patch);
      return Response.json(provider);
    }
    if (method === "DELETE") {
      providers.splice(providers.indexOf(provider), 1);
      return new Response(null, { status: 204 });
    }
    return Response.json(provider);
  }

  return {
    fetch: handle,
    providers,
    roleIdsOf: (userId: string) => [...(userRoleIds.get(userId) ?? [])],
    clientRoleIdsOf: (clientId: string) => clientRoleIds.get(clientId) ?? [],
    serviceRoleIdsOf: (clientId: string) => serviceRoleIds.get(clientId) ?? [],
    permissionsOf: (roleId: string) => permissionsByRole.get(roleId) ?? [],
    roles,
    sessions,
    realms,
    users,
    clients,
    calls,
    eventQueries,
    setClientFailure: (mode: "http" | undefined) => {
      failClients = mode;
    },
    setUserFailure: (mode: "http" | undefined) => {
      failUsers = mode;
    },
    setFailure: (mode: "http" | "network" | undefined) => {
      failRealms = mode;
    },
  };
}
