-- What a role may do. A permission is a plain string a service defines and checks, for example
-- "com.example.inspections.read-inspections:all"; Authflared never interprets it. A person's or service client's
-- access token carries the union of the permissions of the roles they hold, in its "permissions" claim.
-- Deleting a role removes its permissions: that only ever reduces what someone may do.
CREATE TABLE role_permissions (
  realm_id    TEXT NOT NULL REFERENCES realms (id) ON DELETE CASCADE,
  role_id     TEXT NOT NULL,
  permission  TEXT NOT NULL,
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  PRIMARY KEY (role_id, permission),

  FOREIGN KEY (realm_id, role_id) REFERENCES roles (realm_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_role_permissions_realm ON role_permissions (realm_id, role_id);
