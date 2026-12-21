-- Sign in with an emailed one-time code (realm.loginMethods contains "email_otp").
--
-- One row per sign-in attempt: the id is the SHA-256 of the login-session token, so there is at most one live code per attempt and
-- the row disappears with the attempt (ON DELETE CASCADE). Only a keyed hash (HMAC-SHA256 under the Worker secret) of the 6-digit
-- code is stored: a leaked table cannot be brute-forced without the secret, which a bare hash of 10^6 codes could be.
--
-- user_id is NULL when the address belongs to no active user. The row is made anyway, with a code nobody received, so the page, the
-- attempt limit and the timing are the same for every address and the page cannot be used to learn who has an account.
CREATE TABLE email_codes (
  id           TEXT PRIMARY KEY,
  realm_id     TEXT NOT NULL,
  email        TEXT NOT NULL,
  user_id      TEXT,
  code_hash    TEXT NOT NULL,
  expires_at   INTEGER NOT NULL,
  failures     INTEGER NOT NULL DEFAULT 0,          -- wrong codes since the last send; the code dies at the limit
  sends        INTEGER NOT NULL DEFAULT 1,          -- codes sent for this attempt, including resends
  last_sent_at INTEGER NOT NULL,
  created_at   INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  FOREIGN KEY (realm_id) REFERENCES realms (id) ON DELETE CASCADE,
  FOREIGN KEY (id) REFERENCES login_sessions (id) ON DELETE CASCADE,
  FOREIGN KEY (realm_id, user_id) REFERENCES users (realm_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_email_codes_expiry ON email_codes (realm_id, expires_at);
