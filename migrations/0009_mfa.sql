-- Multi-factor authentication: TOTP (authenticator app) plus single-use recovery codes.
--
-- mfa_factors: one TOTP secret per user. The secret is encrypted (AES-256-GCM, key derived from SIGNING_KEY_SECRET, bound to the
-- realm and user); it cannot be hashed because the server must read it back to check a code. confirmed_at stays NULL until the
-- person proves they can generate a code, so an abandoned enrollment never locks anyone out. last_used_step is the newest
-- 30-second step already accepted, which is what stops a code being used twice.
CREATE TABLE mfa_factors (
  id                TEXT PRIMARY KEY,
  realm_id          TEXT NOT NULL,
  user_id           TEXT NOT NULL,
  type              TEXT NOT NULL DEFAULT 'totp' CHECK (type = 'totp'),
  secret_ciphertext TEXT NOT NULL,
  secret_iv         TEXT NOT NULL,
  confirmed_at      INTEGER,
  last_used_step    INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  UNIQUE (realm_id, user_id),
  FOREIGN KEY (realm_id, user_id) REFERENCES users (realm_id, id) ON DELETE CASCADE
);

-- mfa_recovery_codes: only a keyed hash (HMAC-SHA256) of each code is stored. A code works once.
CREATE TABLE mfa_recovery_codes (
  id         TEXT PRIMARY KEY,
  realm_id   TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  code_hash  TEXT NOT NULL,
  used_at    INTEGER,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  UNIQUE (realm_id, user_id, code_hash),
  FOREIGN KEY (realm_id, user_id) REFERENCES users (realm_id, id) ON DELETE CASCADE
);

-- The sign-in session now remembers the second step. user_id is set only after the password was verified and is the ONLY place the
-- second step takes the user from (never from the form). mfa_failures counts wrong codes for this one sign-in attempt.
ALTER TABLE login_sessions ADD COLUMN user_id TEXT;
ALTER TABLE login_sessions ADD COLUMN mfa_stage TEXT CHECK (mfa_stage IS NULL OR mfa_stage IN ('challenge', 'enroll', 'recovery'));
ALTER TABLE login_sessions ADD COLUMN mfa_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE login_sessions ADD COLUMN password_verified_at INTEGER;
