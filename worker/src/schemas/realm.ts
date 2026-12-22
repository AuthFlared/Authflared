import { z } from "@hono/zod-openapi";
import {
  isHeroImage,
  isPlainText,
  LAYOUTS,
  MAX_HEADLINE,
  MAX_TAGLINE,
  MAX_URL_LENGTH,
  MODES,
} from "../domain/client-branding";
import { MAX_ACCESS_TOKEN_TTL_SECONDS } from "../domain/signing-keys";
import { LOGIN_METHODS } from "../domain/login-methods";
import { PaginationQuerySchema, TotalSchema } from "./pagination";

// 3 to 63 characters: lowercase letters, numbers, and hyphens, not starting or ending with a hyphen.
// Mirrors the CHECK constraint on realms.name.
export const RealmNameSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/,
    "Use 3 to 63 lowercase letters, numbers, or hyphens, not starting or ending with a hyphen.",
  )
  .openapi({ example: "acme-production", description: "URL slug used in the issuer. Immutable after creation." });

const Status = z.enum(["active", "disabled"]);
const LoginMethod = z.enum(LOGIN_METHODS);
const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a #rrggbb color.");
const Seconds = (min: number, max: number) => z.number().int().min(min).max(max);

// The realm's default sign-in page design. The logo and accent color are columns of their own; everything else lives here.
// Rejected, never cleaned up: a value that is accepted is safe to put on a page (see domain/client-branding.ts). A client's own
// branding is laid over it field by field.
export const RealmBrandingSchema = z
  .object({
    layout: z.enum(LAYOUTS).openapi({
      description:
        "`centered` is one card in the middle of the page. `split-left` and `split-right` put an image panel beside the form (hidden on phones).",
    }),
    mode: z.enum(MODES).openapi({ description: "`light` or `dark` always; `auto` follows the visitor's device." }),
    heroImageUrl: z
      .string()
      .max(MAX_URL_LENGTH)
      .refine(isHeroImage, "Use an https:// image URL or an uploaded photo.")
      .openapi({
        description: "The image in the split layout\'s panel: an https URL, or the `url` of an uploaded photo.",
      }),
    heroHeadline: z.string().trim().min(1).max(MAX_HEADLINE).refine(isPlainText, "Plain text only."),
    heroTagline: z.string().trim().min(1).max(MAX_TAGLINE).refine(isPlainText, "Plain text only."),
  })
  .partial()
  .strict()
  .openapi("RealmBranding");

// The settings an administrator can change. All optional here; defaults come from the database.
const writable = {
  displayName: z.string().trim().min(1).max(100).openapi({ example: "Production realm" }),
  status: Status,
  logoUrl: z
    .string()
    .max(750_000, "Logos must be under about 512 KB.")
    .nullable()
    .openapi({ description: "https URL or data: URL." }),
  accentColor: Hex.nullable(),
  branding: RealmBrandingSchema.nullable().openapi({
    description: "The default sign-in page design for this realm. Null is the plain centered card.",
  }),
  requireMfa: z.boolean(),
  passwordMinLength: Seconds(8, 128),
  loginMethods: z.array(LoginMethod).min(1).openapi({
    description:
      'Extra ways to sign in. `email_otp` adds "Email me a sign-in code" to the sign-in page; it needs email sending to be set up. Passwords always work.',
  }),
  sessionIdleTimeout: Seconds(60, 2_592_000).openapi({ description: "Seconds." }),
  sessionMaxLifetime: Seconds(300, 7_776_000).openapi({ description: "Seconds." }),
  accessTokenTtl: Seconds(60, MAX_ACCESS_TOKEN_TTL_SECONDS).openapi({ description: "Seconds." }),
  refreshTokenTtl: Seconds(300, 31_536_000).openapi({ description: "Seconds." }),
  refreshTokenRotation: z.boolean().openapi({
    description: "Applies to confidential clients. A public client's refresh tokens always rotate.",
  }),
  signingKeyRotationDays: z.number().int().min(7).max(365).nullable().openapi({
    description: "Rotate the signing key automatically after this many days. Null: only when an administrator asks.",
  }),
};

export const RealmSchema = z
  .object({
    id: z.uuid(),
    name: RealmNameSchema,
    ...writable,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi("Realm");

export const CreateRealmSchema = z
  .object({ name: RealmNameSchema, displayName: writable.displayName })
  .extend(z.object(writable).partial().omit({ displayName: true }).shape)
  .strict()
  .openapi("CreateRealm");

export const UpdateRealmSchema = z.object(writable).partial().strict().openapi("UpdateRealm");

export const RealmListQuerySchema = PaginationQuerySchema;

export const RealmListSchema = z.object({ realms: z.array(RealmSchema), total: TotalSchema }).openapi("RealmList");

export type RealmBranding = z.infer<typeof RealmBrandingSchema>;
export type Realm = z.infer<typeof RealmSchema>;
export type CreateRealm = z.infer<typeof CreateRealmSchema>;
export type UpdateRealm = z.infer<typeof UpdateRealmSchema>;
