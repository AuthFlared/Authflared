-- Password reset links for people who already have an account.
--
-- A trusted application (a service client holding users:reset_password) asks for a link and emails it to the person, exactly
-- as it does for invitations. Only the SHA-256 of the link token is stored, so a leaked table cannot be replayed. Links are
-- single use and short lived, and asking for a new one for the same user kills the older ones.
CREATE TABLE password_resets (
  id           TEXT PRIMARY KEY,                       -- SHA-256 of the link token
  realm_id     TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  client_ref   TEXT,                                   -- the service client that asked for it
  continue_url TEXT,                                   -- where to send the person afterwards (a registered app origin)
  expires_at   INTEGER NOT NULL,
  used_at      INTEGER,
  created_at   INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (realm_id, user_id) REFERENCES users (realm_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_password_resets_user ON password_resets (realm_id, user_id);
