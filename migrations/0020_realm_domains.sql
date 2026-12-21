-- Realm domains: identifier-first sign-in. An app asks for the person's email, POSTs it to /discover, and learns which realm
-- to send them to from the email's domain (ana@acme.co -> realm "acme").
--
-- realm_domains   one email domain claimed by one realm. A domain belongs to at most one realm across the whole deployment, so
--                 discovery always has exactly one answer. Only master-realm administrators add domains, through the admin API,
--                 so a domain is trusted as soon as it is added (no DNS proof yet; add it if realms ever manage their own domains).
CREATE TABLE realm_domains (
  id       TEXT PRIMARY KEY,                                          -- UUID, used in admin URLs
  realm_id TEXT NOT NULL REFERENCES realms (id) ON DELETE CASCADE,

  domain TEXT NOT NULL UNIQUE CHECK (length(domain) BETWEEN 3 AND 253
                                     AND domain = lower(domain)
                                     AND domain GLOB '*.*'
                                     AND domain NOT GLOB '*[^a-z0-9.-]*'),

  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),

  UNIQUE (realm_id, id)
);

CREATE INDEX idx_realm_domains_realm_created ON realm_domains (realm_id, created_at, id);
