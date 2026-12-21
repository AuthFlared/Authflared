-- Master realm for admin authentication. This is a reserved realm that administrators sign into.
-- It is protected from deletion, disabling, and renaming.
-- INSERT OR IGNORE allows this migration to be run multiple times safely.

INSERT OR IGNORE INTO realms (id, name, display_name, require_mfa)
VALUES ('0b1c2d3e-0000-4000-8000-000000000000', 'master', 'Authflared Admin', 0);
