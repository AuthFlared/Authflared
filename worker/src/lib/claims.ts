import type { User } from "../schemas/user";

// What Authflared says about a person (OpenID Connect Core section 5): which claims there are, which scope releases which, and
// the `claims` request parameter that asks for them one by one.
// Name and email are fields of the user. Everything else is read from the user's attributes under its standard name, and left
// out when it is missing or is not the type the standard gives it.

export const SCOPE_CLAIMS: Record<string, readonly string[]> = {
  profile: [
    "name",
    "given_name",
    "family_name",
    "middle_name",
    "nickname",
    "preferred_username",
    "profile",
    "picture",
    "website",
    "gender",
    "birthdate",
    "zoneinfo",
    "locale",
    "updated_at",
  ],
  email: ["email", "email_verified"],
  address: ["address"],
  phone: ["phone_number", "phone_number_verified"],
};
export const USER_CLAIMS = Object.values(SCOPE_CLAIMS).flat();

const URL_CLAIMS = ["profile", "picture", "website"];
const ADDRESS_FIELDS = ["formatted", "street_address", "locality", "region", "postal_code", "country"];

/** How the person signed in, for `acr`. Reported, never enforced: a realm decides whether it requires a second factor. */
export const ACR_ONE_FACTOR = "urn:authflared:acr:1fa";
export const ACR_MFA = "urn:authflared:acr:mfa";

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isWebAddress = (value: string) => /^https?:$/.test(URL.parse(value)?.protocol ?? "");

/** The named claims this user has a value for. Names that are unknown, or that the user has no value for, are left out. */
export function claimsAbout(user: User, names: Iterable<string>): Record<string, unknown> {
  const { attributes } = user;
  const all: Record<string, unknown> = {
    name: user.displayName,
    updated_at: Math.floor(Date.parse(user.updatedAt) / 1000),
    email: user.email,
    email_verified: user.emailVerified,
  };
  for (const name of SCOPE_CLAIMS.profile) {
    const value = attributes[name];
    if (name in all || !isText(value) || (URL_CLAIMS.includes(name) && !isWebAddress(value))) continue;
    all[name] = value;
  }
  if (isText(attributes.phone_number)) {
    all.phone_number = attributes.phone_number;
    all.phone_number_verified = attributes.phone_number_verified === true;
  }
  if (isObject(attributes.address)) {
    const address = Object.entries(attributes.address).filter(([key, v]) => ADDRESS_FIELDS.includes(key) && isText(v));
    if (address.length > 0) all.address = Object.fromEntries(address);
  }
  const wanted = new Set(names);
  return Object.fromEntries(Object.entries(all).filter(([name]) => wanted.has(name)));
}

/** The claims a scope string (space-separated) releases at UserInfo. */
export const claimsOfScope = (scope: string): string[] => scope.split(" ").flatMap((name) => SCOPE_CLAIMS[name] ?? []);

/** The claims an application asked for by name, and where it wants each. */
export type RequestedClaims = { userinfo: string[]; id_token: string[] };

/**
 * Reads the `claims` request parameter (section 5.5). Null when it asks for nothing we have: unknown claims are ignored, as the
 * standard says. Throws a message for the application when it is malformed, or insists on a value we would not check.
 */
export function parseRequestedClaims(raw: string | undefined): RequestedClaims | null {
  if (raw === undefined) return null;
  let parsed: unknown = null;
  try {
    if (raw.length <= 4096) parsed = JSON.parse(raw);
  } catch {
    // Reported below, like anything else that is not an object.
  }
  if (!isObject(parsed)) throw new Error("claims must be a JSON object.");
  const members = (["userinfo", "id_token"] as const).map((place) => {
    const wanted = parsed[place] ?? {};
    if (!isObject(wanted)) throw new Error(`claims.${place} must be a JSON object.`);
    for (const [name, how] of Object.entries(wanted)) {
      if (how !== null && !isObject(how)) throw new Error("Each requested claim must be null or a JSON object.");
      // Going on without checking these would sign in someone, or in some way, the application said it must not accept.
      const insists = how !== null && ("value" in how || "values" in how);
      if (insists && (name === "sub" || (name === "acr" && how.essential === true)))
        throw new Error(`Requiring a particular ${name} value is not supported.`);
    }
    return USER_CLAIMS.filter((name) => Object.hasOwn(wanted, name));
  });
  const [userinfo, id_token] = members;
  return userinfo.length + id_token.length > 0 ? { userinfo, id_token } : null;
}
