import { createApp } from "../app";
import {
  createRealmDomainRoute,
  deleteRealmDomainRoute,
  discoverRealmRoute,
  listRealmDomainsRoute,
} from "../contract/realm-domains";
import { MASTER_REALM } from "../domain/admin";
import { domainOfEmail } from "../domain/realm-domain-rules";
import { issuerOf } from "../lib/issuer";
import { CORS } from "../lib/oauth-http";
import { RealmDomainTakenError } from "../repositories/realm-domains";

// Admin handlers read repositories bound to the realm in the URL by withRealmScope. The public lookup reads the one
// cross-realm repository, set by withDomainLookup. The OpenAPI contract is in contract/realm-domains.ts.
const notFound = (id: string) => ({
  error: { code: "realm_domain_not_found" as const, message: `Domain "${id}" does not exist in this realm.` },
});
const noRealm = {
  error: { code: "realm_not_found_for_email" as const, message: "No realm signs in people with this email address." },
};

export const realmDomainRoutes = createApp()
  .openapi(listRealmDomainsRoute, async (c) =>
    c.json(await c.var.repositories.realmDomains.list(c.req.valid("query")), 200),
  )
  .openapi(createRealmDomainRoute, async (c) => {
    if (c.var.realm.name === MASTER_REALM)
      return c.json(
        {
          error: {
            code: "realm_domain_taken" as const,
            message: "The master realm signs administrators in and is never offered by discovery.",
          },
        },
        409,
      );
    const { domain } = c.req.valid("json");
    try {
      return c.json(await c.var.repositories.realmDomains.create(domain), 201);
    } catch (error) {
      if (error instanceof RealmDomainTakenError)
        return c.json(
          {
            error: {
              code: "realm_domain_taken" as const,
              message: `The domain "${domain}" already belongs to a realm. Remove it there first.`,
            },
          },
          409,
        );
      throw error;
    }
  })
  .openapi(deleteRealmDomainRoute, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await c.var.repositories.realmDomains.delete(id))) return c.json(notFound(id), 404);
    return c.body(null, 204);
  });

export const discoveryRoutes = createApp().openapi(discoverRealmRoute, async (c) => {
  const headers = { ...CORS, "Cache-Control": "no-store" };
  // Per client IP, before anything is looked up, so the list of customer domains cannot be walked quickly. Without the
  // binding (local tests) there is no limit.
  const limiter = c.env.DISCOVERY_LIMITER;
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  if (limiter && !(await limiter.limit({ key: `discover:${ip}` })).success)
    return c.json(
      { error: { code: "rate_limited" as const, message: "Too many lookups. Please wait a minute and try again." } },
      429,
      { ...headers, "Retry-After": "60" },
    );
  const domain = domainOfEmail(c.req.valid("json").email);
  const realm = domain ? await c.var.domainLookup.realmForDomain(domain) : null;
  if (!realm || realm.name === MASTER_REALM) return c.json(noRealm, 404, headers);
  const issuer = issuerOf(c.req.url, realm.name);
  return c.json(
    {
      realm: realm.name,
      displayName: realm.displayName,
      issuer,
      authorizationEndpoint: `${issuer}/oauth/authorize`,
    },
    200,
    headers,
  );
});

// The browser asks before POSTing JSON cross-origin: a web app's sign-in page calls /discover from its own origin.
discoveryRoutes.options("/discover", (c) =>
  c.body(null, 204, {
    ...CORS,
    "Access-Control-Allow-Methods": "POST",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
  }),
);
