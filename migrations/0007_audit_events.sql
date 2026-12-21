-- Audit log: who did what, from where, and whether it worked.
--   category 'authentication'  sign-ins, token exchanges and refreshes, logouts, and refused requests to the OAuth endpoints
--   category 'admin'           changes made through the admin API (realms, users, clients) and refused admin requests
-- Every event belongs to a realm (realm-level admin actions are recorded in `master`, so the trail survives deleting the
-- realm). actor_* and target_* are plain copies, not foreign keys: the log must outlive the users and clients it names.
-- Secrets (passwords, client secrets, tokens, request bodies) are never stored; `details` holds short facts such as which
-- fields a change touched. ip and user_agent are personal data: rows are purged after the retention window (see the
-- repository).

CREATE TABLE audit_events (
  id           TEXT PRIMARY KEY,                                  -- UUID
  realm_id     TEXT NOT NULL REFERENCES realms (id) ON DELETE CASCADE,
  occurred_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),  -- Unix seconds

  category     TEXT NOT NULL CHECK (category IN ('authentication', 'admin')),
  type         TEXT NOT NULL CHECK (length(type) BETWEEN 1 AND 64), -- e.g. login, token, refresh, logout, user.create
  outcome      TEXT NOT NULL CHECK (outcome IN ('success', 'failure')),
  reason       TEXT CHECK (reason IS NULL OR length(reason) <= 120), -- why it failed, e.g. wrong_password, invalid_grant

  actor_id     TEXT,                                              -- the user who signed in, or the administrator
  actor_email  TEXT CHECK (actor_email IS NULL OR length(actor_email) <= 254),
  client_id    TEXT,                                              -- the OAuth client's public id
  target_type  TEXT,                                              -- user, client, realm
  target_id    TEXT,
  target_label TEXT CHECK (target_label IS NULL OR length(target_label) <= 254),

  ip           TEXT CHECK (ip IS NULL OR length(ip) <= 64),
  country      TEXT CHECK (country IS NULL OR length(country) <= 8),
  user_agent   TEXT CHECK (user_agent IS NULL OR length(user_agent) <= 300),
  details      TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details))
);

CREATE INDEX idx_audit_events_realm_time    ON audit_events (realm_id, occurred_at DESC, id);
CREATE INDEX idx_audit_events_realm_outcome ON audit_events (realm_id, outcome, occurred_at DESC);
