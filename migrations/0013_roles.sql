-- Roles: who may use which application.
--
-- roles: a named label in one realm (for example "hr"). user_roles gives it to people. application_roles says which roles an
-- OAuth client requires. An application with no row there is open to every active
-- person in the realm, as before; with rows, a person needs at least one of those roles.
--
-- Deleting a role that an application requires would silently open that application to everyone, so the role foreign key is
-- NO ACTION: the role cannot be deleted until no application depends on it. (The API answers 409 first.) Deleting the
-- application, the user or the realm removes the rows that point at them.
CREATE TABLE roles (
  id       TEXT PRIMARY KEY,                                          -- UUID, used in admin URLs
  realm_id TEXT NOT NULL REFERENCES realms (id) ON DELETE CASCADE,

  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64
                                   AND name NOT GLOB '*[^a-z0-9._-]*'
                                   AND name NOT GLOB '[^a-z0-9]*'),   -- immutable, so an application's rule never changes meaning
  description TEXT CHECK (description IS NULL OR length(description) <= 200),

  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),

  UNIQUE (realm_id, name),
  UNIQUE (realm_id, id)
);

CREATE INDEX idx_roles_realm_created ON roles (realm_id, created_at, id);

CREATE TRIGGER roles_touch_updated_at
AFTER UPDATE ON roles
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE roles SET updated_at = strftime('%s', 'now') WHERE id = NEW.id;
END;

CREATE TABLE user_roles (
  realm_id   TEXT NOT NULL REFERENCES realms (id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL,
  role_id    TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),

  PRIMARY KEY (user_id, role_id),
  -- Composite keys: a row cannot join a user to a role of another realm.
  FOREIGN KEY (realm_id, user_id) REFERENCES users (realm_id, id) ON DELETE CASCADE,
  FOREIGN KEY (realm_id, role_id) REFERENCES roles (realm_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_user_roles_role ON user_roles (realm_id, role_id);

CREATE TABLE application_roles (
  realm_id    TEXT NOT NULL REFERENCES realms (id) ON DELETE CASCADE,
  role_id     TEXT NOT NULL,
  client_ref  TEXT NOT NULL,                                          -- clients.id
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),

  FOREIGN KEY (realm_id, role_id)     REFERENCES roles (realm_id, id),
  FOREIGN KEY (realm_id, client_ref)  REFERENCES clients (realm_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX idx_application_roles_client ON application_roles (client_ref, role_id);
CREATE INDEX idx_application_roles_role ON application_roles (realm_id, role_id);
