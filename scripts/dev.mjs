// Runs the API, the UI with hot reload, and a build watcher together.
//   http://localhost:5173  Vite dev server: instant hot reload (proxies /api to the Worker)
//   http://localhost:8787  Wrangler: the Worker plus the built UI, rebuilt on every change (refresh the tab)
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const npx = process.platform === "win32" ? "npx.cmd" : "npx";
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

// Wrangler refuses to start without the assets directory, so build once if it is missing.
if (!existsSync("web/dist/index.html")) {
  const built = spawnSync(npm, ["run", "build:web"], { stdio: "inherit" });
  if (built.status !== 0) process.exit(built.status ?? 1);
}

// Local secrets. SIGNING_KEY_SECRET encrypts each realm's private signing key in the database, so it is generated once
// (never committed: .dev.vars is gitignored) and kept, or the keys already stored locally could no longer be read.
const secretLine = () => `SIGNING_KEY_SECRET=${randomBytes(32).toString("base64url")}\n`;
if (!existsSync(".dev.vars")) writeFileSync(".dev.vars", secretLine());
else if (!/^SIGNING_KEY_SECRET=./m.test(readFileSync(".dev.vars", "utf8"))) appendFileSync(".dev.vars", secretLine());

// Local D1: apply migrations and load the dev seed. Both are idempotent.
for (const script of ["db:migrate", "db:seed"]) {
  const result = spawnSync(npm, ["run", script, "--silent"], { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const children = [];
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  setTimeout(() => process.exit(code), 300);
}

function run(label, command, args, cwd) {
  const child = spawn(command, args, { cwd, stdio: ["inherit", "pipe", "pipe"] });
  const pipe = (stream, out) => {
    let buffer = "";
    stream.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) out.write(`[${label}] ${line}\n`);
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on("exit", (code) => {
    if (!stopping) {
      console.error(`[${label}] exited with code ${code}; stopping the others.`);
      stop(code ?? 1);
    }
  });
  children.push(child);
}

run("api", npx, ["wrangler", "dev"]);
run("ui", npx, ["vite"], "web");
run("build", npx, ["vite", "build", "--watch"], "web");

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
