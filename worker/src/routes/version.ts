import { createApp } from "../app";
import { getVersionRoute } from "../contract/version";
import { isNewer } from "../domain/version";
import { latestRelease } from "../lib/latest-release";
import { version } from "../../../release.json";

// Only administrators can ask: the running version would tell an attacker which problems have not been fixed here yet.
export const versionRoutes = createApp().openapi(getVersionRoute, async (c) => {
  const latest = c.env.UPDATE_CHECK === "off" ? null : await latestRelease();
  const updateAvailable = latest !== null && isNewer(latest.version, version);
  return c.json(
    {
      version,
      latest: latest?.version ?? null,
      updateAvailable,
      securityUpdate:
        updateAvailable && latest.lastSecurityRelease !== null && isNewer(latest.lastSecurityRelease, version),
      releaseUrl: latest && `https://github.com/Authflared/Authflared/releases/tag/v${latest.version}`,
    },
    200,
  );
});
