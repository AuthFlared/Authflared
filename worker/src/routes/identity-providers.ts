import { createApp } from "../app";
import {
  createIdentityProviderRoute,
  deleteIdentityProviderRoute,
  getIdentityProviderRoute,
  listIdentityProvidersRoute,
  updateIdentityProviderRoute,
} from "../contract/identity-providers";
import { MASTER_REALM } from "../domain/admin";
import { callbackPath } from "../domain/identity-provider-rules";
import { validationError } from "../lib/errors";
import { sealClientSecret } from "../lib/idp-secret";
import { IdentityProviderExistsError } from "../repositories/identity-providers";

// Every handler here reads repositories bound to the realm in the URL by withRealmScope. The OpenAPI contract is in
// contract/identity-providers.ts.
const notFound = (id: string) => ({
  error: {
    code: "identity_provider_not_found" as const,
    message: `Identity provider "${id}" does not exist in this realm.`,
  },
});
const unavailable = (message: string) => ({ error: { code: "identity_providers_unavailable" as const, message } });

const MASTER_MESSAGE =
  "The master realm signs administrators in and cannot use external identity providers. Create a separate realm for them.";
const SECRET_MESSAGE = "SIGNING_KEY_SECRET is not configured, so client secrets cannot be stored safely.";

export const identityProviderRoutes = createApp()
  .openapi(listIdentityProvidersRoute, async (c) => {
    const redirectUri = new URL(callbackPath(c.var.realm.name), c.req.url).toString();
    return c.json(await c.var.repositories.identityProviders.list(c.req.valid("query"), redirectUri), 200);
  })
  .openapi(createIdentityProviderRoute, async (c) => {
    const realm = c.var.realm;
    if (realm.name === MASTER_REALM) return c.json(unavailable(MASTER_MESSAGE), 503);
    const key = c.var.signingSecret;
    if (!key) return c.json(unavailable(SECRET_MESSAGE), 503);
    const { clientSecret, ...input } = c.req.valid("json");
    const redirectUri = new URL(callbackPath(realm.name), c.req.url).toString();
    // The secret is bound to this realm and provider alias, so a copied row will not decrypt anywhere else.
    const sealed = await sealClientSecret(key, realm.id, input.alias, clientSecret);
    try {
      return c.json(await c.var.repositories.identityProviders.create(input, sealed, redirectUri), 201);
    } catch (error) {
      if (error instanceof IdentityProviderExistsError)
        return c.json(
          {
            error: {
              code: "identity_provider_exists" as const,
              message: `An identity provider "${input.alias}" already exists in this realm.`,
            },
          },
          409,
        );
      throw error;
    }
  })
  .openapi(getIdentityProviderRoute, async (c) => {
    const { id } = c.req.valid("param");
    const redirectUri = new URL(callbackPath(c.var.realm.name), c.req.url).toString();
    const provider = await c.var.repositories.identityProviders.get(id, redirectUri);
    return provider ? c.json(provider, 200) : c.json(notFound(id), 404);
  })
  .openapi(updateIdentityProviderRoute, async (c) => {
    const { id } = c.req.valid("param");
    const realm = c.var.realm;
    const { clientSecret, ...patch } = c.req.valid("json");
    const redirectUri = new URL(callbackPath(realm.name), c.req.url).toString();
    const current = await c.var.repositories.identityProviders.get(id, redirectUri);
    if (!current) return c.json(notFound(id), 404);
    // A stored secret is only ever sent to the place it was given for. Pointing the provider somewhere else needs a new one.
    const movesSecret =
      (patch.issuer !== undefined && patch.issuer !== current.issuer) ||
      (patch.clientId !== undefined && patch.clientId !== current.clientId);
    if (movesSecret && clientSecret === undefined)
      return c.json(
        validationError([
          { path: "clientSecret", message: "Send the client secret again when the issuer or client id changes." },
        ]),
        422,
      );
    let sealed: Awaited<ReturnType<typeof sealClientSecret>> | null = null;
    if (clientSecret !== undefined) {
      const key = c.var.signingSecret;
      if (!key) return c.json(unavailable(SECRET_MESSAGE), 503);
      sealed = await sealClientSecret(key, realm.id, current.alias, clientSecret);
    }
    const provider = await c.var.repositories.identityProviders.update(id, patch, sealed, redirectUri);
    return provider ? c.json(provider, 200) : c.json(notFound(id), 404);
  })
  .openapi(deleteIdentityProviderRoute, async (c) => {
    const { id } = c.req.valid("param");
    return (await c.var.repositories.identityProviders.delete(id)) ? c.body(null, 204) : c.json(notFound(id), 404);
  });
