import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { archiveBucket, lockArguments } from "./lock-audit.mjs";

const config = readFileSync(join(import.meta.dirname, "..", "wrangler.jsonc"), "utf8");

test("locks only the archived days, in the bucket the configuration names", () => {
  const bucket = archiveBucket(config);
  const expected = `r2 bucket lock add ${bucket} audit-retention audit/ --retention-days 365`;
  assert.equal(lockArguments(config, "365").join(" "), expected);
});

test("finds a renamed bucket, whatever the order of the settings", () => {
  const renamed = `{ "r2_buckets": [
    { "binding": "BRANDING_IMAGES", "bucket_name": "photos" },
    { "bucket_name": "acme-audit", "binding": "AUDIT_ARCHIVE" }
  ] }`;
  assert.equal(archiveBucket(renamed), "acme-audit");
});

test("refuses to guess the retention or the bucket", () => {
  for (const days of [undefined, "", "0", "-5", "1.5", "forever"]) assert.throws(() => lockArguments(config, days));
  assert.throws(() => archiveBucket(`{ "r2_buckets": [{ "binding": "BRANDING_IMAGES", "bucket_name": "photos" }] }`));
});
