#!/usr/bin/env node
// Prints the notes for the release in release.json, from its section of CHANGELOG.md. Used by .github/workflows/release.yml.
// Fails if the tag, release.json and the changelog disagree.
import { readFileSync } from "node:fs";

const { version, lastSecurityRelease } = JSON.parse(readFileSync("release.json", "utf8"));
const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const tag = process.argv[2];
if (tag !== `v${version}`) fail(`The tag is ${tag}, but release.json says ${version}.`);

const sections = readFileSync("CHANGELOG.md", "utf8").split(/^## /m);
const section = sections.find((text) => text.startsWith(`[${version}]`));
if (!section) fail(`CHANGELOG.md has no section for ${version}.`);

const security = lastSecurityRelease === version;
console.log(`${security ? "**This release fixes a security problem. Please update now.**\n\n" : ""}${section.slice(section.indexOf("\n")).trim()}

## How to update

In your copy: \`npm run update\`, then \`npm install\` and \`git push\`. See [Updating](https://github.com/Authflared/Authflared#updating).`);
