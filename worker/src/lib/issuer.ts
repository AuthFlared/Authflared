/**
 * A realm's issuer: this server's origin plus /realms/{name}. It is the `iss` of every token, the `iss` on authorization
 * responses, and the `issuer` in the discovery document, so all three come from here and cannot disagree.
 */
export const issuerOf = (requestUrl: string, realmName: string) => `${new URL(requestUrl).origin}/realms/${realmName}`;
