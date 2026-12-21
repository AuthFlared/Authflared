-- Tokens: the per-realm keys that sign them, and the refresh tokens that outlive an access token.
--   signing_keys    one RSA key pair per realm (more during a rotation). The public half is published at /oauth/jwks.
--                   The private half is stored only encrypted (AES-GCM) under a Worker secret, never in plaintext.
--   refresh_tokens  one row per refresh token, stored as a SHA-256 of the token. Tokens rotate within a "family"; replaying
--                   one that was already used revokes the whole family.
-- Both belong to a realm and reference their client and user through composite foreign keys on (realm_id, id).

CREATE TABLE signing_keys (
  realm_id  TEXT NOT NULL,
  kid       TEXT NOT NULL,                                     -- RFC 7638 thumbprint of the public key
  algorithm TEXT NOT NULL DEFAULT 'RS256' CHECK (algorithm = 'RS256'),
  status    TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),

  public_jwk      TEXT NOT NULL CHECK (json_valid(public_jwk)),
  private_jwk_enc TEXT NOT NULL,                               -- base64url AES-GCM ciphertext; AAD is "realm_id:kid"
  private_jwk_iv  TEXT NOT NULL,                               -- base64url 96-bit nonce

  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  retired_at INTEGER,

  PRIMARY KEY (realm_id, kid),
  FOREIGN KEY (realm_id) REFERENCES realms (id) ON DELETE CASCADE
);
-- At most one active key per realm. Creating a realm's first key is a plain INSERT OR IGNORE, so two requests that race
-- to do it cannot leave the realm with two signing keys.
CREATE UNIQUE INDEX idx_signing_keys_one_active ON signing_keys (realm_id) WHERE status = 'active';

CREATE TABLE refresh_tokens (
  id         TEXT PRIMARY KEY,                                 -- SHA-256 of the token, never the token
  realm_id   TEXT NOT NULL,
  client_ref TEXT NOT NULL,                                    -- clients.id (not the public client_id)
  user_id    TEXT NOT NULL,
  family_id  TEXT NOT NULL,                                    -- every token descended from one sign-in shares this
  scope      TEXT NOT NULL DEFAULT '',

  expires_at INTEGER NOT NULL,
  used_at    INTEGER,                                          -- set when rotated; a rotated token works once
  revoked_at INTEGER,                                          -- set on every token in a family when a used one is replayed
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),

  FOREIGN KEY (realm_id) REFERENCES realms (id) ON DELETE CASCADE,
  FOREIGN KEY (realm_id, client_ref) REFERENCES clients (realm_id, id) ON DELETE CASCADE,
  FOREIGN KEY (realm_id, user_id)    REFERENCES users   (realm_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_refresh_tokens_family ON refresh_tokens (realm_id, family_id);
CREATE INDEX idx_refresh_tokens_expiry ON refresh_tokens (realm_id, expires_at);
