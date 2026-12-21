-- A realm is an isolated tenant: its own users, clients, keys, and policy.
-- Every other table carries realm_id; nothing except the realm itself is global.
-- Timestamps are Unix seconds (UTC).

CREATE TABLE realms (
  -- Identity
  id           TEXT PRIMARY KEY,                       -- UUID; stable key used by all foreign keys
  name         TEXT NOT NULL UNIQUE                    -- URL slug, part of the issuer: /realms/{name}. Treat as immutable.
               CHECK (length(name) BETWEEN 3 AND 63
                      AND name NOT GLOB '*[^a-z0-9-]*'
                      AND name NOT GLOB '-*' AND name NOT GLOB '*-'),
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 100),
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),

  -- Branding
  logo_url     TEXT,
  -- #rrggbb. Kept to short GLOB patterns: D1 rejects LIKE/GLOB patterns longer than 50 bytes.
  accent_color TEXT CHECK (accent_color IS NULL
                           OR (length(accent_color) = 7
                               AND substr(accent_color, 1, 1) = '#'
                               AND substr(accent_color, 2) NOT GLOB '*[^0-9a-fA-F]*')),

  -- Sign-in policy
  require_mfa             INTEGER NOT NULL DEFAULT 0 CHECK (require_mfa IN (0, 1)),
  allow_registration      INTEGER NOT NULL DEFAULT 0 CHECK (allow_registration IN (0, 1)),
  password_min_length     INTEGER NOT NULL DEFAULT 12 CHECK (password_min_length BETWEEN 8 AND 128),
  login_methods           TEXT NOT NULL DEFAULT '["password"]' CHECK (json_valid(login_methods)),   -- e.g. ["password","passkey","social"]
  allowed_email_domains   TEXT NOT NULL DEFAULT '[]'           CHECK (json_valid(allowed_email_domains)), -- [] means any domain

  -- Session and token lifetimes (seconds)
  session_idle_timeout    INTEGER NOT NULL DEFAULT 1800     CHECK (session_idle_timeout    BETWEEN 60 AND 2592000),
  session_max_lifetime    INTEGER NOT NULL DEFAULT 28800    CHECK (session_max_lifetime    BETWEEN 300 AND 7776000),
  access_token_ttl        INTEGER NOT NULL DEFAULT 900      CHECK (access_token_ttl        BETWEEN 60 AND 86400),
  refresh_token_ttl       INTEGER NOT NULL DEFAULT 2592000  CHECK (refresh_token_ttl       BETWEEN 300 AND 31536000),
  refresh_token_rotation  INTEGER NOT NULL DEFAULT 1        CHECK (refresh_token_rotation IN (0, 1)),

  -- Outbound email (API keys and passwords belong in Worker secrets, not here)
  email_provider TEXT NOT NULL DEFAULT 'none' CHECK (email_provider IN ('none', 'resend', 'ses', 'smtp')),
  email_from     TEXT,
  email_settings TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(email_settings)),   -- region, host, port, username, ...

  -- Anything new that does not need to be queried or indexed
  settings TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings)),

  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),

  CHECK (session_idle_timeout <= session_max_lifetime)
);

CREATE INDEX idx_realms_status ON realms (status);

CREATE TRIGGER realms_touch_updated_at
AFTER UPDATE ON realms
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE realms SET updated_at = strftime('%s', 'now') WHERE id = NEW.id;
END;
