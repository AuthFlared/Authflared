import { z } from "@hono/zod-openapi";
import { isAcceptableIssuer, normalizeScopes } from "../domain/identity-provider-rules";
import { PaginationQuerySchema, TotalSchema } from "./pagination";

const Alias = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "Use lowercase letters, numbers and hyphens, starting with a letter or number.")
  .openapi({
    example: "company-sso",
    description: "Appears in the sign-in address. Unique within the realm and immutable.",
  });
const DisplayName = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .openapi({ example: "Company SSO", description: "The label on the sign-in button." });
const Issuer = z
  .string()
  .trim()
  .refine(
    isAcceptableIssuer,
    "Use the provider's https issuer URL, a public host name with no query, port or credentials.",
  )
  .openapi({
    example: "https://accounts.example.com",
    description: "The OpenID Connect issuer. Discovery is read from `{issuer}/.well-known/openid-configuration`.",
  });
const ClientId = z.string().trim().min(1).max(256).openapi({ example: "authflared" });
const ClientSecret = z
  .string()
  .min(1)
  .max(1024)
  .openapi({ description: "Write-only. Sealed before it is stored and never returned." });
const Scopes = z
  .string()
  .max(256)
  .transform((value, ctx) => {
    const scopes = normalizeScopes(value);
    if (!scopes) ctx.addIssue({ code: "custom", message: "Give up to 20 space-separated scopes." });
    return scopes ?? "";
  })
  .openapi({ example: "openid email profile", description: "`openid` is always requested." });
const Status = z.enum(["enabled", "disabled"]);
const AllowSignUp = z.boolean().openapi({
  description:
    "Create an account for someone the realm does not know yet. Off, only people who already have an account can sign in this way.",
});

export const IdentityProviderSchema = z
  .object({
    id: z.uuid(),
    realmId: z.uuid(),
    alias: Alias,
    displayName: DisplayName,
    issuer: Issuer,
    clientId: ClientId,
    hasClientSecret: z.boolean(),
    scopes: z.string(),
    status: Status,
    allowSignUp: AllowSignUp,
    linkedUsers: z.number().int().openapi({ description: "People who have signed in with this provider." }),
    redirectUri: z
      .url()
      .openapi({ description: "Register this address with the provider as an allowed redirect URI." }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi("IdentityProvider");

export const CreateIdentityProviderSchema = z
  .object({
    alias: Alias,
    displayName: DisplayName,
    issuer: Issuer,
    clientId: ClientId,
    clientSecret: ClientSecret,
    scopes: Scopes.optional(),
    status: Status.optional(),
    allowSignUp: AllowSignUp.optional(),
  })
  .strict()
  .openapi("CreateIdentityProvider");

export const UpdateIdentityProviderSchema = z
  .object({
    displayName: DisplayName,
    issuer: Issuer,
    clientId: ClientId,
    clientSecret: ClientSecret.openapi({
      description: "Required when the issuer or client id changes: a stored secret is never sent to a new place.",
    }),
    scopes: Scopes,
    status: Status,
    allowSignUp: AllowSignUp,
  })
  .partial()
  .strict()
  .openapi("UpdateIdentityProvider");

export const IdentityProviderListSchema = z
  .object({ providers: z.array(IdentityProviderSchema), total: TotalSchema })
  .openapi("IdentityProviderList");

export const IdentityProviderListQuerySchema = PaginationQuerySchema;

export type IdentityProvider = z.infer<typeof IdentityProviderSchema>;
export type CreateIdentityProvider = z.infer<typeof CreateIdentityProviderSchema>;
export type UpdateIdentityProvider = z.infer<typeof UpdateIdentityProviderSchema>;
export type IdentityProviderListFilter = z.infer<typeof IdentityProviderListQuerySchema>;
