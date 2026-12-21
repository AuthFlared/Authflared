-- OAuth 2.0 / OpenID Connect clients (applications that sign users in). Like users, every client belongs to
-- exactly one realm, and every repository query filters on realm_id. Deleting a realm deletes its clients.

CREATE TABLE clients (
  id        TEXT PRIMARY KEY,                                         -- UUID, used in admin URLs
  realm_id  TEXT NOT NULL REFERENCES realms (id) ON DELETE CASCADE,

  -- The public OAuth `client_id`: lowercase letters, numbers, and hyphens, not starting or ending with one.
  -- GLOB patterns stay under D1's 50-byte limit.
  client_id TEXT NOT NULL CHECK (length(client_id) BETWEEN 3 AND 100
                                 AND client_id NOT GLOB '*[^a-z0-9-]*'
                                 AND client_id NOT GLOB '-*' AND client_id NOT GLOB '*-'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  description TEXT CHECK (description IS NULL OR length(description) <= 500),

  protocol    TEXT NOT NULL DEFAULT 'oidc' CHECK (protocol IN ('oidc', 'oauth2')),
  client_type TEXT NOT NULL DEFAULT 'confidential' CHECK (client_type IN ('confidential', 'public')),
  status      TEXT NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled', 'disabled')),

  redirect_uris TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(redirect_uris)),
  grant_types   TEXT NOT NULL DEFAULT '["authorization_code"]' CHECK (json_valid(grant_types)),
  require_pkce  INTEGER NOT NULL DEFAULT 1 CHECK (require_pkce IN (0, 1)),

  -- Only a SHA-256 of the secret is stored; the secret itself is shown once, when it is created or rotated.
  secret_hash       TEXT,
  secret_last4      TEXT,
  secret_rotated_at INTEGER,

  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),

  -- Public clients cannot keep a secret, so they must use PKCE and never hold one.
  CHECK (client_type = 'confidential' OR (require_pkce = 1 AND secret_hash IS NULL)),

  UNIQUE (realm_id, client_id),   -- the same client_id may exist in different realms
  UNIQUE (realm_id, id)
);

CREATE INDEX idx_clients_realm_status  ON clients (realm_id, status);
CREATE INDEX idx_clients_realm_created ON clients (realm_id, created_at, id);

CREATE TRIGGER clients_touch_updated_at
AFTER UPDATE ON clients
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE clients SET updated_at = strftime('%s', 'now') WHERE id = NEW.id;
END;
