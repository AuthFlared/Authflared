#!/usr/bin/env node
// Creates (or recovers) the first administrator: a user in the `master` realm, plus the `admin-console` client the
// admin console signs in with. Run it once after the migrations, and again to reset that admin's password.
//
//   ORIGIN=https://auth.example.com ADMIN_EMAIL=you@example.com node scripts/bootstrap-admin.mjs --remote
//
// ORIGIN is where the console is served (it becomes the client's redirect URI). The password is read from
// ADMIN_PASSWORD, or prompted without echo. Only its salted hash is written, to a private temp file that is deleted.
import { pbkdf2Sync, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const target = process.argv[2];
if (target !== "--local" && target !== "--remote")
  fail(
    "Usage: node scripts/bootstrap-admin.mjs --local|--remote   (ORIGIN, ADMIN_EMAIL and optionally ADMIN_PASSWORD in the environment)",
  );

let origin;
try {
  const url = new URL(process.env.ORIGIN ?? "");
  if (url.protocol !== "https:" && url.hostname !== "localhost") throw new Error();
  origin = url.origin;
} catch {
  fail("ORIGIN must be an https:// origin (http:// only for localhost), for example https://auth.example.com");
}

const email = (process.env.ADMIN_EMAIL ?? "").trim().toLowerCase();
if (!/^[^\s'"@]+@[^\s'"@]+\.[^\s'"@]{2,}$/.test(email) || email.length > 254)
  fail("ADMIN_EMAIL must be a valid email address.");

/** Reads a line from the terminal without echoing it. */
function promptHidden(label) {
  if (!process.stdin.isTTY) fail("Set ADMIN_PASSWORD, or run this in a terminal to be prompted.");
  return new Promise((resolve) => {
    process.stdout.write(label);
    let value = "";
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", function onData(chunk) {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n") {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(value);
        }
        if (char === "\u0003") process.exit(130);
        value = char === "\u007f" ? value.slice(0, -1) : value + char;
      }
    });
  });
}

const password = process.env.ADMIN_PASSWORD ?? (await promptHidden("Admin password (at least 12 characters): "));
if (password.length < 12 || password.length > 128) fail("The password must be 12 to 128 characters.");

// Same format as worker/src/lib/password.ts: pbkdf2-sha256$<iterations>$<base64 salt>$<base64 hash>.
const ITERATIONS = 100_000;
const salt = randomBytes(16);
const passwordHash = `pbkdf2-sha256$${ITERATIONS}$${salt.toString("base64")}$${pbkdf2Sync(password, salt, ITERATIONS, 32, "sha256").toString("base64")}`;

const redirectUris = JSON.stringify([`${origin}/admin/callback`]);
const sql = `
INSERT INTO users (id, realm_id, email, email_verified, display_name, status, password_hash, password_updated_at)
  SELECT '${randomUUID()}', id, '${email}', 1, 'Administrator', 'active', '${passwordHash}', strftime('%s', 'now') FROM realms WHERE name = 'master'
  ON CONFLICT (realm_id, email) DO UPDATE SET status = 'active', password_hash = excluded.password_hash, password_updated_at = excluded.password_updated_at, failed_login_count = 0, locked_until = NULL;

INSERT INTO clients (id, realm_id, client_id, name, description, protocol, client_type, redirect_uris, grant_types, require_pkce)
  SELECT '${randomUUID()}', id, 'admin-console', 'Admin console', 'The AuthFlared admin console', 'oidc', 'public', '${redirectUris}', '["authorization_code","refresh_token"]', 1 FROM realms WHERE name = 'master'
  ON CONFLICT (realm_id, client_id) DO UPDATE SET redirect_uris = excluded.redirect_uris, status = 'enabled';
`;

const dir = mkdtempSync(join(tmpdir(), "authflared-"));
const file = join(dir, "bootstrap.sql");
try {
  writeFileSync(file, sql, { mode: 0o600 });
  const result = spawnSync("npx", ["wrangler", "d1", "execute", "authflared", target, "--file", file], {
    stdio: "inherit",
  });
  if (result.status !== 0) fail("wrangler failed; nothing was changed.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`Administrator ${email} is ready. Sign in at ${origin}/`);
