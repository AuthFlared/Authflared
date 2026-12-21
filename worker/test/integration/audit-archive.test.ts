import { describe, expect, it } from "vitest";
import { archiveAuditLogs, MAX_DAYS_PER_RUN, type AuditManifest } from "../../src/lib/audit-archive";
import { AuditEventRepository } from "../../src/repositories/audit-events";
import { RealmRepository } from "../../src/repositories/realms";
import { createTestBucket } from "../support/r2";
import { testEnv } from "../support/helpers";

const DAY = 86_400;
// A fixed "now": 2026-11-12 00:15 UTC, when the cron fires.
const NOW = Date.parse("2026-11-12T00:15:00Z") / 1000;
const at = (day: string, time = "10:00:00") => Date.parse(`${day}T${time}Z`) / 1000;

async function setup(bucketOptions: { failPuts?: boolean } = {}, withBucket = true) {
  const { bucket, objects } = createTestBucket(bucketOptions);
  const env = { ...testEnv(), ...(withBucket ? { AUDIT_ARCHIVE: bucket } : {}) } as Env;
  const realms = new RealmRepository(env.DB);
  const acme = await realms.create({ name: "acme", displayName: "Acme" } as never);
  const other = await realms.create({ name: "other", displayName: "Other" } as never);
  const log = (realmId: string) => new AuditEventRepository(env.DB, realmId);
  const count = async (realmId: string) =>
    (await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE realm_id = ?")
      .bind(realmId)
      .first<{ n: number }>())!.n;
  return { env, objects, acme, other, log, count };
}

const event = (type: string) => ({ category: "authentication" as const, type, outcome: "success" as const });
const gunzip = async (data: Uint8Array) =>
  new Response(new Blob([data as unknown as ArrayBuffer]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
const sha256 = async (data: Uint8Array | string) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
};
const manifestOf = (objects: Map<string, Uint8Array>, key: string) =>
  JSON.parse(new TextDecoder().decode(objects.get(key)!)) as AuditManifest;

describe("audit archive", () => {
  it("writes a finished day as gzipped NDJSON with a manifest that matches the file", async () => {
    const { env, objects, acme, log } = await setup();
    await log(acme.id).record(event("login"), at("2026-11-11", "09:00:00"));
    await log(acme.id).record(event("token"), at("2026-11-11", "23:59:59"));
    await log(acme.id).record(event("login"), at("2026-11-12", "00:05:00")); // today: not finished, must not be archived

    await archiveAuditLogs(env, NOW);

    const file = `audit/${acme.id}/2026/11/11.ndjson.gz`;
    const lines = (await gunzip(objects.get(file)!))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines.map((e) => e.type)).toEqual(["login", "token"]);
    const manifest = manifestOf(objects, `audit/${acme.id}/2026/11/11.manifest.json`);
    expect(manifest).toMatchObject({ count: 2, file, day: "2026-11-11", previousManifestSha256: null });
    expect(manifest.sha256).toBe(await sha256(objects.get(file)!));
    expect(manifest.firstId).toBe(lines[0].id);
    expect(manifest.lastId).toBe(lines[1].id);
    expect(objects.has(`audit/${acme.id}/2026/11/12.ndjson.gz`)).toBe(false);
  });

  it("chains manifests across days, including days with no events", async () => {
    const { env, objects, acme, log } = await setup();
    await log(acme.id).record(event("login"), at("2026-11-09"));
    await log(acme.id).record(event("login"), at("2026-11-11"));

    await archiveAuditLogs(env, NOW);

    const key = (day: string) => `audit/${acme.id}/2026/11/${day}.manifest.json`;
    const text = (day: string) => new TextDecoder().decode(objects.get(key(day))!);
    expect(manifestOf(objects, key("10"))).toMatchObject({ count: 0, file: null, sha256: null });
    expect(manifestOf(objects, key("10")).previousManifestSha256).toBe(await sha256(text("09")));
    expect(manifestOf(objects, key("11")).previousManifestSha256).toBe(await sha256(text("10")));
  });

  it("is idempotent: a second run changes nothing and a lost place is recovered", async () => {
    const { env, objects, acme, log } = await setup();
    await log(acme.id).record(event("login"), at("2026-11-11"));
    await archiveAuditLogs(env, NOW);
    const before = new Map([...objects].map(([k, v]) => [k, [...v].join(",")]));

    await archiveAuditLogs(env, NOW);
    expect(new Map([...objects].map(([k, v]) => [k, [...v].join(",")]))).toEqual(before);

    objects.delete(`state/audit/${acme.id}.json`); // a run that stopped before saving its place
    await archiveAuditLogs(env, NOW);
    expect(new Map([...objects].map(([k, v]) => [k, [...v].join(",")]))).toEqual(before);
  });

  it("keeps realms apart", async () => {
    const { env, objects, acme, other, log } = await setup();
    await log(acme.id).record(event("login"), at("2026-11-11"));
    await log(other.id).record(event("token"), at("2026-11-11"));
    await archiveAuditLogs(env, NOW);

    const read = async (realmId: string) =>
      (await gunzip(objects.get(`audit/${realmId}/2026/11/11.ndjson.gz`)!))
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l).type);
    expect(await read(acme.id)).toEqual(["login"]);
    expect(await read(other.id)).toEqual(["token"]);
  });

  it("archives large days in several batches without losing or repeating an event", async () => {
    const { env, objects, acme, log } = await setup();
    for (let i = 0; i < 1203; i++) await log(acme.id).record(event(`e${i}`), at("2026-11-11") + (i % 7));
    await archiveAuditLogs(env, NOW);
    const lines = (await gunzip(objects.get(`audit/${acme.id}/2026/11/11.ndjson.gz`)!)).trim().split("\n");
    expect(lines).toHaveLength(1203);
    expect(new Set(lines.map((l) => JSON.parse(l).id)).size).toBe(1203);
  });

  it("removes events from D1 only once they are archived and past retention", async () => {
    const { env, acme, log, count } = await setup();
    await log(acme.id).record(event("old"), NOW - 95 * DAY);
    await log(acme.id).record(event("recent"), NOW - 5 * DAY);
    await archiveAuditLogs(env, NOW);
    expect(await count(acme.id)).toBe(1); // the 95-day-old one is archived (max 31 days per run) and past retention
  });

  it("keeps old events in D1 when the archive cannot be written", async () => {
    const { env, acme, log, count } = await setup({ failPuts: true });
    await log(acme.id).record(event("old"), NOW - 95 * DAY);
    await archiveAuditLogs(env, NOW); // logs the failure, does not throw
    expect(await count(acme.id)).toBe(1);
  });

  it("does not purge days it has not reached yet", async () => {
    const { env, objects, acme, log, count } = await setup();
    await log(acme.id).record(event("ancient"), NOW - 150 * DAY);
    await log(acme.id).record(event("old"), NOW - 95 * DAY);
    await archiveAuditLogs(env, NOW);
    // One run archives MAX_DAYS_PER_RUN days from the earliest event, which stops well short of day -95.
    expect(MAX_DAYS_PER_RUN).toBeLessThan(55);
    expect(await count(acme.id)).toBe(1);
    expect([...objects.keys()].some((k) => k.endsWith(".ndjson.gz"))).toBe(true);
  });

  it("without an R2 bucket it still enforces the retention period", async () => {
    const { env, acme, log, count } = await setup({}, false);
    await log(acme.id).record(event("old"), NOW - 95 * DAY);
    await log(acme.id).record(event("recent"), NOW - 5 * DAY);
    await archiveAuditLogs(env, NOW);
    expect(await count(acme.id)).toBe(1);
  });
});
