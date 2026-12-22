-- The one-time link that creates the first administrator. `npm run deploy` stores one and prints it while the master realm has no
-- users (scripts/setup-link.mjs); opening it lets that person choose their email and password in the browser.
CREATE TABLE setup_links (
  id         TEXT PRIMARY KEY,                       -- SHA-256 of the link token
  realm_id   TEXT NOT NULL REFERENCES realms (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
