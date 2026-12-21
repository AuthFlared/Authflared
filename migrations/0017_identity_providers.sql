-- Identity providers: let people sign in with an account from another OpenID Connect provider.
--
-- identity_providers   one external OIDC provider configured for a realm. The client secret is sealed (AES-GCM) before it is
--                      stored and never returned by the API.
-- federated_identities (provider, subject) -> local user. The subject is the provider's stable "sub", never the email, so an
--                      email change at the provider cannot move the link. Removing a provider or a user removes its links.
-- login_sessions       gains the state of the trip to the provider (state hash, nonce, PKCE verifier). One trip per sign-in
--                      attempt, cleared when the provider sends the person back, so a callback can be used once.
CREATE TABLE identity_providers (
  id       TEXT PRIMARY KEY,                                          -- UUID, used in admin URLs
  realm_id TEXT NOT NULL REFERENCES realms (id) ON DELETE CASCADE,

  alias        TEXT NOT NULL CHECK (length(alias) BETWEEN 1 AND 64
                                    AND alias NOT GLOB '*[^a-z0-9-]*'
                                    AND alias NOT GLOB '[^a-z0-9]*'), -- in the sign-in URL and the redirect URI: immutable
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 64),
  issuer       TEXT NOT NULL CHECK (length(issuer) <= 512),           -- https URL; discovery is read from it
  client_id    TEXT NOT NULL CHECK (length(client_id) BETWEEN 1 AND 256),

  client_secret_ciphertext TEXT NOT NULL,
  client_secret_iv         TEXT NOT NULL,

  scopes        TEXT NOT NULL DEFAULT 'openid email profile' CHECK (length(scopes) <= 256),
  status        TEXT NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled', 'disabled')),
  allow_sign_up INTEGER NOT NULL DEFAULT 0 CHECK (allow_sign_up IN (0, 1)),  -- create a user for someone nobody knows yet

  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),

  UNIQUE (realm_id, alias),
  UNIQUE (realm_id, id)
);

CREATE INDEX idx_identity_providers_realm_created ON identity_providers (realm_id, created_at, id);

CREATE TRIGGER identity_providers_touch_updated_at
AFTER UPDATE ON identity_providers
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE identity_providers SET updated_at = strftime('%s', 'now') WHERE id = NEW.id;
END;

CREATE TABLE federated_identities (
  realm_id    TEXT NOT NULL REFERENCES realms (id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL,
  subject     TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 255),
  user_id     TEXT NOT NULL,
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),

  PRIMARY KEY (provider_id, subject),
  FOREIGN KEY (realm_id, provider_id) REFERENCES identity_providers (realm_id, id) ON DELETE CASCADE,
  FOREIGN KEY (realm_id, user_id)     REFERENCES users (realm_id, id)              ON DELETE CASCADE
);

CREATE INDEX idx_federated_identities_user ON federated_identities (realm_id, user_id);

ALTER TABLE login_sessions ADD COLUMN idp_id       TEXT;     -- identity_providers.id the person was sent to
ALTER TABLE login_sessions ADD COLUMN idp_state    TEXT;     -- SHA-256 of the "state" sent to the provider
ALTER TABLE login_sessions ADD COLUMN idp_nonce    TEXT;
ALTER TABLE login_sessions ADD COLUMN idp_verifier TEXT;     -- PKCE code_verifier
