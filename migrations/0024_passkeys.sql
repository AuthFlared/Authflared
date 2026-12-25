-- Passkeys (WebAuthn). Only the public half of a passkey ever reaches the server, so nothing here needs encrypting.
-- counter is what the authenticator last reported; it is 0 for good on most synced passkeys. A passkey belongs to one realm.
CREATE TABLE passkeys (
  id            TEXT PRIMARY KEY,
  realm_id      TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  credential_id TEXT NOT NULL,                                   -- base64url, chosen by the authenticator
  public_key    TEXT NOT NULL,                                   -- COSE key, base64url
  counter       INTEGER NOT NULL DEFAULT 0,
  transports    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(transports)),
  synced        INTEGER NOT NULL DEFAULT 0 CHECK (synced IN (0, 1)),
  last_used_at  INTEGER,
  created_at    INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  UNIQUE (realm_id, credential_id),
  FOREIGN KEY (realm_id, user_id) REFERENCES users (realm_id, id) ON DELETE CASCADE
);
CREATE INDEX passkeys_by_user ON passkeys (realm_id, user_id);

-- The challenge this sign-in attempt is waiting for. Taken back once, so an answer cannot be replayed.
ALTER TABLE login_sessions ADD COLUMN passkey_challenge TEXT;
