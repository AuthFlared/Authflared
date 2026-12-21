-- Sign-in: passwords on users, plus the two short-lived tables the authorization flow needs.
--   login_sessions        one row per request a client sends to /oauth/authorize, until the user signs in
--   authorization_codes   the single-use code a client receives after sign-in, to exchange for tokens
-- Both tables belong to a realm and reference their client (and user) through composite foreign keys on
-- (realm_id, id), so a row can never point at a client or user in a different realm.

ALTER TABLE users ADD COLUMN password_hash TEXT;               -- PBKDF2; never selected except when signing in
ALTER TABLE users ADD COLUMN password_updated_at INTEGER;
ALTER TABLE users ADD COLUMN failed_login_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN locked_until INTEGER;             -- Unix seconds; NULL when not locked

CREATE TABLE login_sessions (
  id         TEXT PRIMARY KEY,                                 -- SHA-256 of the token held by the browser, never the token
  realm_id   TEXT NOT NULL,
  client_ref TEXT NOT NULL,                                    -- clients.id (not the public client_id)

  redirect_uri          TEXT NOT NULL,                         -- already matched exactly against the client's registered URIs
  scope                 TEXT NOT NULL DEFAULT '',
  state                 TEXT,                                  -- echoed back to the client untouched
  nonce                 TEXT,
  code_challenge        TEXT,
  code_challenge_method TEXT CHECK (code_challenge_method IS NULL OR code_challenge_method = 'S256'),
  login_hint            TEXT,

  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),

  CHECK ((code_challenge IS NULL) = (code_challenge_method IS NULL)),
  FOREIGN KEY (realm_id) REFERENCES realms (id) ON DELETE CASCADE,
  FOREIGN KEY (realm_id, client_ref) REFERENCES clients (realm_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_login_sessions_expiry ON login_sessions (realm_id, expires_at);

CREATE TABLE authorization_codes (
  id         TEXT PRIMARY KEY,                                 -- SHA-256 of the code
  realm_id   TEXT NOT NULL,
  client_ref TEXT NOT NULL,
  user_id    TEXT NOT NULL,

  redirect_uri          TEXT NOT NULL,
  scope                 TEXT NOT NULL DEFAULT '',
  nonce                 TEXT,
  code_challenge        TEXT,
  code_challenge_method TEXT CHECK (code_challenge_method IS NULL OR code_challenge_method = 'S256'),

  expires_at INTEGER NOT NULL,
  used_at    INTEGER,                                          -- set when exchanged; a code works once
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),

  CHECK ((code_challenge IS NULL) = (code_challenge_method IS NULL)),
  FOREIGN KEY (realm_id) REFERENCES realms (id) ON DELETE CASCADE,
  FOREIGN KEY (realm_id, client_ref) REFERENCES clients (realm_id, id) ON DELETE CASCADE,
  FOREIGN KEY (realm_id, user_id)    REFERENCES users   (realm_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_authorization_codes_expiry ON authorization_codes (realm_id, expires_at);
