#!/usr/bin/env node
// Makes the audit archive write-once: adds an R2 bucket lock, so nobody can delete or overwrite an archived day until it is
// `days` old. Run it once, after the first deploy:
//
//   npm run audit-lock -- 365
//
// Only `audit/` is locked. `state/` holds the archive's progress and must stay writable.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const RULE = "audit-retention";
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

/** The bucket bound as AUDIT_ARCHIVE in wrangler.jsonc, whatever the owner called it. */
export function archiveBucket(config) {
  const binding = config.match(/\{[^{}]*\}/g)?.find((entry) => /"binding"\s*:\s*"AUDIT_ARCHIVE"/.test(entry));
  const name = /"bucket_name"\s*:\s*"([^"]+)"/.exec(binding ?? "")?.[1];
  if (!name) throw new Error("wrangler.jsonc has no bucket bound as AUDIT_ARCHIVE.");
  return name;
}

/** The arguments for wrangler. The number of days is always the owner's choice: locked logs cannot be deleted early. */
export function lockArguments(config, days) {
  if (!/^[1-9]\d{0,4}$/.test(days ?? "")) throw new Error("Say for how many days archived logs must be kept.");
  return ["r2", "bucket", "lock", "add", archiveBucket(config), RULE, "audit/", "--retention-days", days];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = lockArguments(readFileSync("wrangler.jsonc", "utf8"), process.argv[2]);
    process.exit(spawnSync(npx, ["wrangler", ...args], { stdio: "inherit" }).status ?? 1);
  } catch (error) {
    console.error(error.message);
    console.error("Usage: npm run audit-lock -- <days>");
    process.exit(1);
  }
}
