#!/usr/bin/env node
// The last step of `npm run deploy`: `wrangler deploy` (extra arguments are passed on), then, while there is no administrator,
// a link for creating the first one. Wrangler reports the Worker's address in its output file, so the link is ready to open.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { printSetupLink } from "./setup-link.mjs";

const npx = process.platform === "win32" ? "npx.cmd" : "npx";
const args = process.argv.slice(2);

// A build service may already collect this output; then read it where it was asked for instead of moving it.
const { WRANGLER_OUTPUT_FILE_PATH: givenFile, WRANGLER_OUTPUT_FILE_DIRECTORY: givenDirectory } = process.env;
const ownDirectory = givenFile || givenDirectory ? null : mkdtempSync(join(tmpdir(), "authflared-deploy-"));

/** Where the Worker is served: a custom domain if it has one, otherwise its workers.dev address. */
function deployedOrigin() {
  const directory = givenDirectory ?? ownDirectory;
  const files = givenFile ? [givenFile] : readdirSync(directory).map((name) => join(directory, name));
  const deploys = files
    .flatMap((file) => readFileSync(file, "utf8").split("\n"))
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.type === "deploy")
    .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
  const targets = deploys.at(-1)?.targets ?? [];
  const custom = targets.map((target) => /^([a-z0-9.-]+) \(custom domain/.exec(target)?.[1]).find(Boolean);
  return custom ? `https://${custom}` : (targets.find((target) => /^https:\/\/[a-z0-9.-]+$/.test(target)) ?? null);
}

let status = 1;
try {
  status =
    spawnSync(npx, ["wrangler", "deploy", ...args], {
      stdio: "inherit",
      env: ownDirectory ? { ...process.env, WRANGLER_OUTPUT_FILE_DIRECTORY: ownDirectory } : process.env,
    }).status ?? 1;
  if (status === 0 && !args.includes("--dry-run")) {
    try {
      let origin = null;
      try {
        origin = deployedOrigin();
      } catch {
        // Only the address is missing: the link is still printed, with a placeholder.
      }
      printSetupLink(origin);
    } catch (error) {
      // The deployment itself worked, so this must not fail it.
      console.warn(`Could not create a setup link: ${error.message}`);
      console.warn("Get one with: npm run setup-link -- https://<your-worker-address>");
    }
  }
} finally {
  if (ownDirectory) rmSync(ownDirectory, { recursive: true, force: true });
}
process.exit(status);
