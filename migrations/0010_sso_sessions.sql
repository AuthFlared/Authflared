-- Single sign-on. A person who signs in at the hosted page gets a cookie that names a row here, so the next application
-- that sends them to /oauth/authorize can skip the sign-in page until the session ends.
--
-- Only the SHA-256 of the cookie token is stored, so a leaked table cannot be replayed. Two clocks end a session:
-- last_seen_at + the realm's session_idle_timeout (slides forward on every use) and expires_at (the realm's
-- session_max_lifetime, fixed when the session starts). Timestamps are Unix seconds (UTC).

CREATE TABLE sso_sessions (
  id           TEXT PRIMARY KEY,                           -- SHA-256 of the token in the browser's cookie, never the token
  realm_id     TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  auth_time    INTEGER NOT NULL,                           -- when the person actually proved who they are (OIDC auth_time)
  mfa          INTEGER NOT NULL DEFAULT 0 CHECK (mfa IN (0, 1)),  -- whether a second factor was part of that
  last_seen_at INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  created_at   INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (realm_id, user_id) REFERENCES users (realm_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_sso_sessions_user   ON sso_sessions (realm_id, user_id);
CREATE INDEX idx_sso_sessions_expiry ON sso_sessions (realm_id, expires_at);

-- The time of the sign-in a code was issued for, so the ID token can carry auth_time. NULL for codes issued before this.
ALTER TABLE authorization_codes ADD COLUMN auth_time INTEGER;
