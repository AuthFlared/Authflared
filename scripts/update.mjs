#!/usr/bin/env node
// Brings your copy of Authflared up to the newest release:
//
//   npm run update            the newest release
//   npm run update -- 0.2.0   a particular one
//
// It applies what changed between your release and that one, so your own settings and changes stay. The result is one local
// commit. Nothing is pushed or deployed until you do it.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const UPSTREAM = process.env.AUTHFLARED_UPSTREAM ?? "https://github.com/Authflared/Authflared.git";
const SETTINGS = "wrangler.jsonc";
const VERSION = /^\d+\.\d+\.\d+$/;

const fail = (message) => {
  console.error(`\n${message}`);
  process.exit(1);
};
const git = (args, options = {}) => spawnSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28, ...options });
const must = (args, options) => {
  const result = git(args, options);
  if (result.status !== 0) fail(`git ${args[0]} failed:\n${(result.stderr || result.error?.message || "").trim()}`);
  return result.stdout;
};
const newestFirst = (a, b) => {
  const [left, right] = [a.split(".").map(Number), b.split(".").map(Number)];
  return right[0] - left[0] || right[1] - left[1] || right[2] - left[2];
};

process.chdir(must(["rev-parse", "--show-toplevel"]).trim());
if (must(["status", "--porcelain"]).trim())
  fail("You have changes that are not committed. Commit or stash them first.");

const current = JSON.parse(readFileSync("release.json", "utf8")).version;
const released = must(["ls-remote", "--tags", "--refs", UPSTREAM])
  .split("\n")
  .map((line) => line.split("refs/tags/v")[1])
  .filter((version) => VERSION.test(version ?? ""))
  .sort(newestFirst);
const wanted = process.argv[2] ?? released[0];
if (!released.includes(wanted)) fail(`There is no release ${wanted ?? "yet"}.`);
if (!released.includes(current))
  fail(`Your version, ${current}, is not a release, so the changes since it are unknown.`);
if (newestFirst(wanted, current) >= 0) {
  console.log(`Nothing to do: you have ${current}.`);
  process.exit(0);
}

// Kept outside refs/tags, so they never mix with your own tags.
const ref = (version) => `refs/authflared/v${version}`;
must([
  "fetch",
  "--quiet",
  "--no-tags",
  "--depth=1",
  UPSTREAM,
  ...[current, wanted].map((v) => `+refs/tags/v${v}:${ref(v)}`),
]);

const unmerged = () => must(["diff", "--name-only", "--diff-filter=U"]).split("\n").filter(Boolean);

/** Applies the changes to `paths` and returns the files that need a person to decide. */
function apply(paths) {
  const patch = must(["diff", "--binary", "--full-index", ref(current), ref(wanted), "--", ...paths]);
  if (!patch) return [];
  const before = unmerged();
  const result = git(["apply", "--3way", "--index", "--whitespace=nowarn"], { input: patch });
  const conflicts = unmerged().filter((file) => !before.includes(file));
  if (result.status !== 0 && conflicts.length === 0) {
    must(["reset", "--hard", "--quiet"]);
    fail(`The update could not be applied, and nothing was changed:\n${result.stderr.trim()}`);
  }
  return conflicts;
}

// .github is about developing Authflared itself, and the Deploy to Cloudflare button leaves part of it out of your copy.
// The settings go last: they hold your own names and ids, so they are the likeliest to need a decision.
const conflicts = apply([".", ":(exclude).github", `:(exclude)${SETTINGS}`]);
conflicts.push(...apply([SETTINGS]));

const NEXT = `  npm install
  git push

If Cloudflare builds from your repository, the push deploys it. Otherwise run: npm run deploy`;

if (conflicts.length > 0)
  fail(`Updated to ${wanted}, except where your changes and the release touch the same lines:

${conflicts.map((file) => `  ${file}`).join("\n")}

Open each file, look for <<<<<<<, and keep what you need (in ${SETTINGS}, keep your own names and ids). Then:

  git add -A
  git commit -m "Update Authflared to ${wanted}"
${NEXT}

To undo everything instead: git reset --hard`);

// The hooks would check the new code with the old dependencies. They run again on your next commit.
must(["-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", `Update Authflared from ${current} to ${wanted}`]);
console.log(`Updated from ${current} to ${wanted}, as one commit. Look at it with: git show

What changed: https://github.com/Authflared/Authflared/releases/tag/v${wanted}

To deploy it:

${NEXT}`);
