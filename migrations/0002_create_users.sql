-- Users belong to exactly one realm. realm_id is NOT NULL on every row, and every query in the
-- repository layer filters on it, so one realm can never read or change another realm's users.
-- Deleting a realm deletes its users.

CREATE TABLE users (
  id             TEXT PRIMARY KEY,                                    -- UUID
  realm_id       TEXT NOT NULL REFERENCES realms (id) ON DELETE CASCADE,

  -- Stored lowercase so uniqueness is case-insensitive. The LIKE pattern is short on purpose: D1 rejects
  -- LIKE/GLOB patterns longer than 50 bytes.
  email          TEXT NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254 AND email LIKE '_%@_%.__%'),
  email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1)),
  display_name   TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 100),
  status         TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('active', 'invited', 'disabled')),
  mfa_enrolled   INTEGER NOT NULL DEFAULT 0 CHECK (mfa_enrolled IN (0, 1)),
  last_active_at INTEGER,                                             -- Unix seconds; NULL until the first sign-in
  attributes     TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(attributes)),  -- custom profile attributes

  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),

  UNIQUE (realm_id, email),     -- the same address may exist in different realms
  UNIQUE (realm_id, id)         -- lets child tables reference (realm_id, user_id) so a row cannot point across realms
);

CREATE INDEX idx_users_realm_status  ON users (realm_id, status);
CREATE INDEX idx_users_realm_created ON users (realm_id, created_at, id);

CREATE TRIGGER users_touch_updated_at
AFTER UPDATE ON users
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE users SET updated_at = strftime('%s', 'now') WHERE id = NEW.id;
END;
