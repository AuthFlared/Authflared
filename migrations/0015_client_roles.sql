-- Roles a service client holds itself. A client_credentials token has no person behind it, so it carries these in its
-- "roles" claim, and the receiving service resolves them to permissions exactly as it does for a person's roles.
-- (application_roles is the opposite: the roles a PERSON needs to use an application.)
-- Removing a role from a machine only reduces what it may do, so deleting the role or the client cascades.
CREATE TABLE client_roles (
  realm_id    TEXT NOT NULL REFERENCES realms (id) ON DELETE CASCADE,
  client_ref  TEXT NOT NULL,                                          -- clients.id
  role_id     TEXT NOT NULL,
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  PRIMARY KEY (client_ref, role_id),

  FOREIGN KEY (realm_id, role_id)    REFERENCES roles (realm_id, id) ON DELETE CASCADE,
  FOREIGN KEY (realm_id, client_ref) REFERENCES clients (realm_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_client_roles_role ON client_roles (realm_id, role_id);
