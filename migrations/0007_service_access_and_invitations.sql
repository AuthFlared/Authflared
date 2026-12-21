-- Service access and invitations.
--
-- service_scopes: what a confidential client may ask for with the client_credentials grant. Empty (the default) means
-- the grant yields nothing, so clients that merely list the grant stay inert until someone allows a scope for them.
ALTER TABLE clients ADD COLUMN service_scopes TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(service_scopes));

-- A link that lets someone who has never signed in choose their first password. Only the SHA-256 of the link token is
-- stored, so a leaked table cannot be replayed. Links are single use and expire.
CREATE TABLE invitations (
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

CREATE INDEX idx_invitations_user ON invitations (realm_id, user_id);
