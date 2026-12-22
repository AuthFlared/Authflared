import { createApp } from "../app";
import { listSigningKeysRoute, replaceSigningKeysRoute, rotateSigningKeyRoute } from "../contract/signing-keys";

// Every handler here reads repositories bound to the realm in the URL by withRealmScope. The OpenAPI contract is in
// contract/signing-keys.ts, the timing in domain/signing-keys.ts.
const notConfigured = {
  error: { code: "signing_unavailable" as const, message: "SIGNING_KEY_SECRET is not configured on the server." },
};

export const signingKeyRoutes = createApp()
  .openapi(listSigningKeysRoute, async (c) => c.json(await c.var.repositories.keys.list(c.req.valid("query")), 200))
  .openapi(rotateSigningKeyRoute, async (c) => {
    const secret = c.var.signingSecret;
    if (!secret) return c.json(notConfigured, 503);
    const key = await c.var.repositories.keys.rotate(secret);
    return key
      ? c.json(key, 201)
      : c.json(
          {
            error: {
              code: "rotation_in_progress" as const,
              message: "A new key is already waiting to take over. Try again once it signs.",
            },
          },
          409,
        );
  })
  .openapi(replaceSigningKeysRoute, async (c) => {
    const secret = c.var.signingSecret;
    if (!secret) return c.json(notConfigured, 503);
    return c.json(await c.var.repositories.keys.replaceAll(secret), 201);
  });
