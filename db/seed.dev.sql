-- Local development data only. Applied by `npm run db:seed` (and by `npm run dev`); never run against production.
-- INSERT OR IGNORE keeps it safe to run repeatedly.
INSERT OR IGNORE INTO realms (id, name, display_name, require_mfa) VALUES
  ('0b1c2d3e-0000-4000-8000-000000000000', 'master',          'Authflared Admin',  0),
  ('0b1c2d3e-0001-4000-8000-000000000001', 'acme-production', 'Production realm', 1),
  ('0b1c2d3e-0002-4000-8000-000000000002', 'acme-staging',    'Staging realm',    0),
  ('0b1c2d3e-0003-4000-8000-000000000003', 'acme-sandbox',    'Sandbox realm',    0);

-- Master realm admin. Email: admin@example.com, password: AuthFlared-dev-1
INSERT OR IGNORE INTO users (id, realm_id, email, email_verified, display_name, status, mfa_enrolled, last_active_at, password_hash, password_updated_at)
  SELECT '1a000000-0000-4000-8000-000000000000', id, 'admin@example.com', 1, 'Admin', 'active', 0, strftime('%s', 'now'), 'pbkdf2-sha256$100000$KzNwABCxREPOVJYwYoFolg==$nIfscsUoONRvYtjXODbwxFQmWeNLcUHcg3rwpTjZZmA=', strftime('%s', 'now') FROM realms WHERE name = 'master';

-- Demo users. Every one has the development password  AuthFlared-dev-1  (never use it anywhere real). The realm is looked up by name, so each user stays attached to the right realm. One statement per
-- user: D1 limits compound SELECTs (UNION / multi-row VALUES) to 5 terms, so a single big INSERT would fail.
INSERT OR IGNORE INTO users (id, realm_id, email, email_verified, display_name, status, mfa_enrolled, last_active_at, password_hash, password_updated_at)
  SELECT '1a000000-0000-4000-8000-000000000001', id, 'mia.chen@example.com', 1, 'Mia Chen', 'active', 1, strftime('%s', 'now') - 120, 'pbkdf2-sha256$100000$KzNwABCxREPOVJYwYoFolg==$nIfscsUoONRvYtjXODbwxFQmWeNLcUHcg3rwpTjZZmA=', strftime('%s', 'now') FROM realms WHERE name = 'acme-production';
INSERT OR IGNORE INTO users (id, realm_id, email, email_verified, display_name, status, mfa_enrolled, last_active_at, password_hash, password_updated_at)
  SELECT '1a000000-0000-4000-8000-000000000002', id, 'alex.morgan@example.com', 1, 'Alex Morgan', 'active', 1, strftime('%s', 'now') - 1080, 'pbkdf2-sha256$100000$KzNwABCxREPOVJYwYoFolg==$nIfscsUoONRvYtjXODbwxFQmWeNLcUHcg3rwpTjZZmA=', strftime('%s', 'now') FROM realms WHERE name = 'acme-production';
INSERT OR IGNORE INTO users (id, realm_id, email, email_verified, display_name, status, mfa_enrolled, last_active_at, password_hash, password_updated_at)
  SELECT '1a000000-0000-4000-8000-000000000003', id, 'sam.rivera@example.com', 1, 'Sam Rivera', 'active', 0, strftime('%s', 'now') - 86400, 'pbkdf2-sha256$100000$KzNwABCxREPOVJYwYoFolg==$nIfscsUoONRvYtjXODbwxFQmWeNLcUHcg3rwpTjZZmA=', strftime('%s', 'now') FROM realms WHERE name = 'acme-production';
INSERT OR IGNORE INTO users (id, realm_id, email, email_verified, display_name, status, mfa_enrolled, last_active_at, password_hash, password_updated_at)
  SELECT '1a000000-0000-4000-8000-000000000004', id, 'taylor.kim@example.com', 1, 'Taylor Kim', 'invited', 1, strftime('%s', 'now') - 345600, 'pbkdf2-sha256$100000$KzNwABCxREPOVJYwYoFolg==$nIfscsUoONRvYtjXODbwxFQmWeNLcUHcg3rwpTjZZmA=', strftime('%s', 'now') FROM realms WHERE name = 'acme-production';
INSERT OR IGNORE INTO users (id, realm_id, email, email_verified, display_name, status, mfa_enrolled, last_active_at, password_hash, password_updated_at)
  SELECT '1a000000-0000-4000-8000-000000000005', id, 'mia.chen@example.com', 1, 'Mia Chen', 'active', 0, strftime('%s', 'now') - 3600, 'pbkdf2-sha256$100000$KzNwABCxREPOVJYwYoFolg==$nIfscsUoONRvYtjXODbwxFQmWeNLcUHcg3rwpTjZZmA=', strftime('%s', 'now') FROM realms WHERE name = 'acme-staging';
INSERT OR IGNORE INTO users (id, realm_id, email, email_verified, display_name, status, mfa_enrolled, last_active_at, password_hash, password_updated_at)
  SELECT '1a000000-0000-4000-8000-000000000006', id, 'qa.bot@example.com', 1, 'QA Bot', 'active', 0, strftime('%s', 'now') - 600, 'pbkdf2-sha256$100000$KzNwABCxREPOVJYwYoFolg==$nIfscsUoONRvYtjXODbwxFQmWeNLcUHcg3rwpTjZZmA=', strftime('%s', 'now') FROM realms WHERE name = 'acme-staging';

-- Admin console client (public, PKCE required). Redirect URIs for local development.
INSERT OR IGNORE INTO clients (id, realm_id, client_id, name, description, protocol, client_type, redirect_uris, grant_types, require_pkce, secret_hash, secret_last4, secret_rotated_at)
  SELECT '2b000000-0000-4000-8000-000000000000', id, 'admin-console', 'Authflared Admin Console', 'Admin UI', 'oidc', 'public', '["http://localhost:5173/admin/callback","http://localhost:8787/admin/callback"]', '["authorization_code","refresh_token"]', 1, NULL, NULL, NULL FROM realms WHERE name = 'master';

-- Demo clients, one statement each (see the note above about D1's compound SELECT limit). The secret hash is a
-- placeholder that no real secret can match; rotate a client's secret in the UI to get a working one.

INSERT OR IGNORE INTO clients (id, realm_id, client_id, name, description, protocol, client_type, redirect_uris, grant_types, require_pkce, secret_hash, secret_last4, secret_rotated_at)
  SELECT '2b000000-0000-4000-8000-000000000001', id, 'acme-dashboard-web', 'acme-dashboard', 'Customer dashboard', 'oidc', 'confidential', '["https://dashboard.acme.co/callback"]', '["authorization_code","refresh_token"]', 1, 'dev-seed-placeholder', 'a1b2', strftime('%s', 'now') - 86400 FROM realms WHERE name = 'acme-production';
INSERT OR IGNORE INTO clients (id, realm_id, client_id, name, description, protocol, client_type, redirect_uris, grant_types, require_pkce, secret_hash, secret_last4, secret_rotated_at)
  SELECT '2b000000-0000-4000-8000-000000000002', id, 'developer-portal', 'developer-portal', 'Public developer portal (SPA)', 'oidc', 'public', '["https://developers.acme.co/callback","http://localhost:3000/callback"]', '["authorization_code","refresh_token"]', 1, NULL, NULL, NULL FROM realms WHERE name = 'acme-production';
INSERT OR IGNORE INTO clients (id, realm_id, client_id, name, description, protocol, client_type, redirect_uris, grant_types, require_pkce, secret_hash, secret_last4, secret_rotated_at)
  SELECT '2b000000-0000-4000-8000-000000000003', id, 'support-center-prod', 'support-center', 'Support agent console', 'oauth2', 'confidential', '["https://support.acme.co/callback"]', '["authorization_code"]', 1, 'dev-seed-placeholder', 'c3d4', strftime('%s', 'now') - 864000 FROM realms WHERE name = 'acme-production';
INSERT OR IGNORE INTO clients (id, realm_id, client_id, name, description, protocol, client_type, redirect_uris, grant_types, require_pkce, secret_hash, secret_last4, secret_rotated_at)
  SELECT '2b000000-0000-4000-8000-000000000004', id, 'acme-dashboard-web', 'acme-dashboard', 'Staging dashboard', 'oidc', 'confidential', '["https://staging.dashboard.acme.co/callback","http://localhost:3000/callback"]', '["authorization_code","refresh_token"]', 1, 'dev-seed-placeholder', 'e5f6', strftime('%s', 'now') - 3600 FROM realms WHERE name = 'acme-staging';
