import { seal } from "./seal";

// How an identity provider's client secret is sealed at rest. The purpose gives it a key of its own (see lib/seal.ts), and the
// associated data binds it to one realm and one provider alias, so a row copied elsewhere cannot be opened.
export const IDP_SECRET_PURPOSE = "identity-provider-client-secret";
export const idpSecretAad = (realmId: string, alias: string) => `${realmId}:${alias}`;

export const sealClientSecret = (key: string, realmId: string, alias: string, secret: string) =>
  seal(
    key,
    IDP_SECRET_PURPOSE,
    new TextEncoder().encode(secret) as Uint8Array<ArrayBuffer>,
    idpSecretAad(realmId, alias),
  );
