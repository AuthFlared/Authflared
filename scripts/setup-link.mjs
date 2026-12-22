#!/usr/bin/env node
// Prints a one-time link for creating the first administrator in the browser. `npm run deploy` does this by itself; run it
// alone to get a new link:
//
//   npm run setup-link -- https://auth.example.com
//
// Does nothing once an administrator exists (scripts/bootstrap-admin.mjs resets a lost password). Only the SHA-256 of the
// link's token is stored. A new link replaces the one before it.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

const LIFETIME_HOURS = 24;
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

/** Stores a new link and returns its path, or null if there is already an administrator. */
function createLink(target) {
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token).digest("hex");
  const sql = [
    "DELETE FROM setup_links",
    `INSERT INTO setup_links (id, realm_id, expires_at)
       SELECT '${hash}', id, strftime('%s', 'now') + ${LIFETIME_HOURS * 3600} FROM realms
       WHERE name = 'master' AND NOT EXISTS (SELECT 1 FROM users WHERE realm_id = realms.id)`,
    "SELECT COUNT(*) AS links FROM setup_links",
  ].join("; ");
  const result = spawnSync(npx, ["wrangler", "d1", "execute", "DB", target, "--json", "--command", sql], {
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || "wrangler failed").trim());
  const answers = JSON.parse(result.stdout.slice(result.stdout.indexOf("[")));
  return answers.at(-1).results[0].links > 0 ? `/realms/master/setup/${token}` : null;
}

/** `origin` is where the Worker is served, or null when that is not known. */
export function printSetupLink(origin, target = "--remote") {
  // Anyone can read the logs of a public repository's workflow, and whoever opens the link first becomes the administrator.
  if (process.env.GITHUB_ACTIONS) {
    console.log(
      "No setup link is printed in GitHub Actions logs. Run `npm run setup-link -- https://<address>` yourself.",
    );
    return;
  }
  const path = createLink(target);
  if (!path) return console.log("Authflared already has an administrator, so no setup link is needed.");
  const line = "=".repeat(72);
  console.log(`
${line}
  FINISH SETTING UP AUTHFLARED

  Open this link to create your administrator account:

  ${origin ?? "https://<your-worker-address>"}${path}

  It works once, for ${LIFETIME_HOURS} hours. Keep it private: whoever opens it first
  becomes the administrator. Expired? Deploy again for a new one.
${line}
`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const local = args.includes("--local");
  try {
    const { origin, protocol, hostname } = new URL(args.find((arg) => !arg.startsWith("--")) ?? "");
    if (protocol !== "https:" && hostname !== "localhost") throw new Error();
    printSetupLink(origin, local ? "--local" : "--remote");
  } catch (error) {
    console.error(error.message || "");
    console.error("Usage: npm run setup-link -- https://<your-worker-address>");
    process.exit(1);
  }
}
