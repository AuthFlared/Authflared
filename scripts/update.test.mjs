// Runs scripts/update.mjs against small local repositories: an upstream with releases, and a copy made the way the
// Deploy to Cloudflare button makes one (a single unrelated commit, renamed settings, no workflow files).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

const SCRIPT = join(import.meta.dirname, "update.mjs");
// A git hook sets GIT_DIR and friends, which would point these commands at the real repository.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
let root, upstream, copy;

const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" });
const write = (dir, files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
};
const read = (name) => readFileSync(join(copy, name), "utf8");
const init = (dir) => {
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "commit.gpgsign", "false");
};
const commit = (dir) => {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "change");
};
const release = (version, files, removed = []) => {
  write(upstream, { ...files, "release.json": JSON.stringify({ version }) });
  for (const name of removed) rmSync(join(upstream, name));
  commit(upstream);
  git(upstream, "tag", `v${version}`);
};
const update = (...args) =>
  spawnSync(process.execPath, [join(copy, "scripts/update.mjs"), ...args], {
    cwd: copy,
    env: { ...env, AUTHFLARED_UPSTREAM: upstream },
    encoding: "utf8",
  });
const pkg = (name, dependency) =>
  `{\n  "name": "${name}",\n  "version": "0.0.0",\n  "dependencies": { "x": "${dependency}" }\n}\n`;
const settings = (name, extra = "") =>
  `{\n  "name": "${name}",\n  "main": "a",\n  "x": 1,\n  "y": 2,\n  "z": 3${extra}\n}\n`;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "authflared-update-"));
  [upstream, copy] = [join(root, "upstream"), join(root, "copy")];
  init(upstream);
  mkdirSync(join(upstream, "scripts"));
  copyFileSync(SCRIPT, join(upstream, "scripts/update.mjs"));
  release("0.1.0", {
    "code.js": "old\n",
    "package.json": pkg("authflared", "1"),
    "gone.js": "x\n",
    "logo.bin": "\0\x01old",
    "wrangler.jsonc": settings("authflared"),
    ".github/workflows/ci.yml": "one\n",
  });
  init(copy);
  for (const name of ["code.js", "gone.js", "logo.bin", "release.json", "scripts/update.mjs"]) {
    mkdirSync(dirname(join(copy, name)), { recursive: true });
    copyFileSync(join(upstream, name), join(copy, name));
  }
  write(copy, { "wrangler.jsonc": settings("my-login"), "package.json": pkg("my-login", "1") });
  commit(copy);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("applies the newest release as one commit and keeps the owner's settings and files", () => {
  write(copy, { "mine.js": "mine\n" });
  commit(copy);
  release("0.9.0", { "code.js": "middle\n" });
  release(
    "0.10.0",
    {
      "code.js": "new\n",
      "added.js": "added\n",
      "package.json": pkg("authflared", "2"),
      "logo.bin": "\0\x02new",
      "wrangler.jsonc": settings("authflared", ',\n  "new": true'),
      ".github/workflows/ci.yml": "two\n",
    },
    ["gone.js"],
  );
  const before = Number(git(copy, "rev-list", "--count", "HEAD"));
  const result = update();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read("code.js"), "new\n");
  assert.equal(read("added.js"), "added\n");
  assert.equal(read("logo.bin"), "\0\x02new");
  assert.equal(read("package.json"), pkg("my-login", "2"));
  assert.equal(read("mine.js"), "mine\n");
  assert.equal(read("wrangler.jsonc"), settings("my-login", ',\n  "new": true'));
  assert.equal(existsSync(join(copy, "gone.js")), false);
  assert.equal(existsSync(join(copy, ".github")), false);
  assert.equal(Number(git(copy, "rev-list", "--count", "HEAD")), before + 1);
  assert.equal(git(copy, "status", "--porcelain"), "");
  assert.equal(git(copy, "tag"), "");
  assert.match(update().stdout, /Nothing to do: you have 0\.10\.0/);
});

test("installs a chosen release and refuses one that does not exist", () => {
  release("0.2.0", { "code.js": "two\n" });
  release("0.3.0", { "code.js": "three\n" });
  assert.match(update("9.9.9").stderr, /There is no release 9\.9\.9/);
  assert.equal(update("0.2.0").status, 0);
  assert.equal(read("code.js"), "two\n");
});

test("leaves lines both sides changed to the owner, without committing", () => {
  write(copy, { "code.js": "my change\n" });
  commit(copy);
  release("0.2.0", { "code.js": "new\n", "added.js": "added\n", "wrangler.jsonc": settings("renamed") });
  const head = git(copy, "rev-parse", "HEAD");
  const result = update();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^ {2}code\.js$/m);
  assert.match(result.stderr, /^ {2}wrangler\.jsonc$/m);
  assert.match(read("code.js"), /<<<<<<<[\s\S]*my change[\s\S]*new/);
  assert.match(read("wrangler.jsonc"), /my-login/);
  assert.equal(read("added.js"), "added\n");
  assert.equal(git(copy, "rev-parse", "HEAD"), head);
});

test("changes nothing when the patch cannot be applied or there is uncommitted work", () => {
  rmSync(join(copy, "code.js"));
  commit(copy);
  release("0.2.0", { "code.js": "new\n", "added.js": "added\n" });
  const result = update();
  assert.equal(result.status, 1);
  if (/nothing was changed/.test(result.stderr)) assert.equal(git(copy, "status", "--porcelain"), "");
  else assert.match(result.stderr, /code\.js/);

  git(copy, "reset", "-q", "--hard");
  write(copy, { "notes.txt": "draft\n" });
  assert.match(update().stderr, /not committed/);
  assert.equal(read("notes.txt"), "draft\n");
});
