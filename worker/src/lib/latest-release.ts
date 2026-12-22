import { isVersion } from "../domain/version";
import { readLimited } from "./read-limited";

// Every release carries its release.json as a file. Reading that, rather than GitHub's API, needs no token and has no rate limit
// shared with everyone else on the same address. The request says nothing about this deployment.
const LATEST = "https://github.com/Authflared/Authflared/releases/latest/download/release.json";
const TIMEOUT_MS = 3000;
const MAX_BYTES = 4096;
const CACHE_SECONDS = 3600;

export type LatestRelease = { version: string; lastSecurityRelease: string | null };

/** The newest release, or null when it cannot be read. An update check must never break anything. */
export async function latestRelease(): Promise<LatestRelease | null> {
  try {
    const response = await fetch(LATEST, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": CACHE_SECONDS, "400-599": 60 } },
    });
    const bytes = response.ok ? await readLimited(response, MAX_BYTES) : null;
    if (!bytes) return null;
    const { version, lastSecurityRelease } = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    if (!isVersion(version)) return null;
    return { version, lastSecurityRelease: isVersion(lastSecurityRelease) ? lastSecurityRelease : null };
  } catch {
    return null;
  }
}
