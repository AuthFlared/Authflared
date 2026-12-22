// The timing of a signing key rotation. A new key is published, then signs, and the old one is removed once nothing it signed
// can still be valid.

/** Applications may cache the key list this long (the JWKS response's max-age). */
export const JWKS_MAX_AGE_SECONDS = 300;
/** From publishing a new key until it signs: twice the cache time, so everyone has it first. */
export const KEY_ACTIVATION_DELAY_SECONDS = 2 * JWKS_MAX_AGE_SECONDS;
/** The longest `accessTokenTtl` a realm may set. */
export const MAX_ACCESS_TOKEN_TTL_SECONDS = 86_400;
/** From a key's last signature until it is removed: the longest token lifetime, and an hour for clocks that disagree. */
export const KEY_RETIREMENT_SECONDS = MAX_ACCESS_TOKEN_TTL_SECONDS + 3600;

type Dated = { activatesAt: number | null; createdAt: number };
const startOf = (key: Dated) => key.activatesAt ?? 0;

/** The key that signs at `now`: the one that started last. */
export const signingKeyAt = <T extends Dated>(keys: T[], now: number): T | null =>
  keys
    .filter((key) => startOf(key) <= now)
    .reduce<T | null>((latest, key) => (latest && startOf(latest) >= startOf(key) ? latest : key), null);

export const isWaiting = (key: Dated, now: number) => startOf(key) > now;

/** Whether a realm that rotates every `days` should start a rotation, given its newest key. */
export const rotationDue = (newest: Dated, days: number, now: number) =>
  now - (newest.activatesAt ?? newest.createdAt) >= days * 86_400;
