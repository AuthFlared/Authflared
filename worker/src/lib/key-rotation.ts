import { hasUsableKeySecret } from "./jwt";
import { signingKeySources } from "../middleware/repositories";

/**
 * The daily half of key rotation: deletes keys past their removal date, and starts a rotation in every active realm whose
 * `signingKeyRotationDays` has passed. A failure in one realm is logged and does not stop the others.
 */
export async function rotateDueSigningKeys(env: Env, now = Math.floor(Date.now() / 1000)): Promise<void> {
  const { realms, keysOf, auditLogOf } = signingKeySources(env);
  const secret = env.SIGNING_KEY_SECRET;
  const page = 100;
  for (let offset = 0; ; offset += page) {
    const { realms: batch, total } = await realms.list({ limit: page, offset });
    for (const realm of batch) {
      try {
        const keys = keysOf(realm.id);
        await keys.purgeRemoved(now);
        if (realm.signingKeyRotationDays === null || realm.status !== "active" || !hasUsableKeySecret(secret)) continue;
        const key = await keys.rotateIfDue(secret, realm.signingKeyRotationDays, now);
        if (key)
          await auditLogOf(realm.id).record({
            category: "admin",
            type: "signing_key.rotate",
            outcome: "success",
            targetType: "signing_key",
            targetId: key.id,
            details: { automatic: true },
          });
      } catch (error) {
        console.error("signing key rotation failed", realm.id, error instanceof Error ? error.message : error);
      }
    }
    if (offset + page >= total) break;
  }
}
