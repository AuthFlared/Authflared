import { auditArchiveSources } from "../middleware/repositories";
import { AUDIT_RETENTION_DAYS, type AuditCursor, type AuditEventRepository } from "../repositories/audit-events";

// The daily audit archive. Each night every realm's events for each finished UTC day are written to R2 as gzipped NDJSON
// (one JSON event per line), with a small manifest beside it. Manifests are chained: each records the SHA-256 of the one
// before, so a missing or altered day is detectable. Events leave D1 only after their day is archived, and never before the
// retention period is over.
//
// Layout, all under the realm's id (names can change):
//   audit/{realmId}/{yyyy}/{mm}/{dd}.ndjson.gz     the events (absent for a day with none)
//   audit/{realmId}/{yyyy}/{mm}/{dd}.manifest.json what the file holds, and the previous manifest's hash
//   state/audit/{realmId}.json                      the last archived day; the only object that is ever overwritten
// Archive objects are written once and never replaced, so a bucket lock (retention) rule on `audit/` is safe.

const DAY = 86_400;
const BATCH = 500;
/** A run catches up at most this many days, so a long outage cannot exhaust one invocation. */
export const MAX_DAYS_PER_RUN = 31;

type State = { day: string; manifestSha256: string };

/** What a day's manifest says. The same inputs always produce the same text, so a retry changes nothing. */
export type AuditManifest = {
  version: 1;
  realmId: string;
  day: string;
  count: number;
  firstId: string | null;
  lastId: string | null;
  file: string | null;
  bytes: number;
  sha256: string | null;
  previousManifestSha256: string | null;
};

const dayOf = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);
const startOf = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;
const nextDay = (day: string) => dayOf(startOf(day) + DAY);

const dataKey = (realmId: string, day: string) =>
  `audit/${realmId}/${day.slice(0, 4)}/${day.slice(5, 7)}/${day.slice(8, 10)}.ndjson.gz`;
const manifestKey = (realmId: string, day: string) => dataKey(realmId, day).replace(/\.ndjson\.gz$/, ".manifest.json");
const stateKey = (realmId: string) => `state/audit/${realmId}.json`;

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Archives one finished day of one realm and returns the state to remember. */
async function archiveDay(
  bucket: R2Bucket,
  audit: AuditEventRepository,
  realmId: string,
  day: string,
  previous: State | null,
): Promise<State> {
  const existing = await bucket.get(manifestKey(realmId, day));
  if (existing) {
    // Already archived (an earlier run stopped before saving its place). The stored manifest is the record: reuse it.
    return { day, manifestSha256: await sha256Hex(await existing.text()) };
  }

  const from = startOf(day);
  const lines: string[] = [];
  let firstId: string | null = null;
  let lastId: string | null = null;
  let after: AuditCursor | null = null;
  do {
    const batch = await audit.batchBetween(from, from + DAY, after, BATCH);
    for (const event of batch.events) {
      firstId ??= event.id;
      lastId = event.id;
      lines.push(JSON.stringify(event));
    }
    after = batch.next;
  } while (after);

  let file: string | null = null;
  let bytes = 0;
  let fileHash: string | null = null;
  if (lines.length > 0) {
    const body = await gzip(`${lines.join("\n")}\n`);
    file = dataKey(realmId, day);
    bytes = body.byteLength;
    fileHash = await sha256Hex(body);
    // Never replace an archive object. If a previous run wrote the file but not its manifest, the rows are the same.
    if (!(await bucket.head(file))) await bucket.put(file, body, { httpMetadata: { contentType: "application/gzip" } });
  }

  const manifest: AuditManifest = {
    version: 1,
    realmId,
    day,
    count: lines.length,
    firstId,
    lastId,
    file,
    bytes,
    sha256: fileHash,
    previousManifestSha256: previous?.manifestSha256 ?? null,
  };
  const text = JSON.stringify(manifest);
  await bucket.put(manifestKey(realmId, day), text, { httpMetadata: { contentType: "application/json" } });
  return { day, manifestSha256: await sha256Hex(text) };
}

async function archiveRealm(bucket: R2Bucket | undefined, realmId: string, audit: AuditEventRepository, now: number) {
  const retentionCutoff = now - AUDIT_RETENTION_DAYS * DAY;
  if (!bucket) {
    await audit.purgeBefore(retentionCutoff);
    return;
  }

  const stored = await bucket.get(stateKey(realmId));
  let state: State | null = stored ? ((await stored.json()) as State) : null;
  const earliest = await audit.earliest();
  let day = state ? nextDay(state.day) : earliest === null ? null : dayOf(earliest);
  const yesterday = dayOf(now - DAY);

  for (let done = 0; day !== null && day <= yesterday && done < MAX_DAYS_PER_RUN; done++) {
    state = await archiveDay(bucket, audit, realmId, day, state);
    await bucket.put(stateKey(realmId), JSON.stringify(state));
    day = nextDay(day);
  }

  // Anything not yet archived stays in D1, however old: losing the only copy would defeat the point.
  await audit.purgeBefore(Math.min(retentionCutoff, state ? startOf(nextDay(state.day)) : 0));
}

/**
 * The nightly job. A failure in one realm is logged (without anything about people) and does not stop the others; the next
 * run picks up where this one stopped.
 */
export async function archiveAuditLogs(env: Env, now = Math.floor(Date.now() / 1000)): Promise<void> {
  const { realms, auditLogOf } = auditArchiveSources(env);
  const page = 100;
  for (let offset = 0; ; offset += page) {
    const { realms: batch, total } = await realms.list({ limit: page, offset });
    for (const realm of batch) {
      try {
        await archiveRealm(env.AUDIT_ARCHIVE, realm.id, auditLogOf(realm.id), now);
      } catch (error) {
        console.error("audit archive failed", realm.id, error instanceof Error ? error.message : error);
      }
    }
    if (offset + page >= total) break;
  }
}
