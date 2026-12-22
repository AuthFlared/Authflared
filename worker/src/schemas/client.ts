import { z } from "@hono/zod-openapi";
import {
  isHeroImage,
  HEX_COLOR,
  isLogoValue,
  isPlainText,
  LAYOUTS,
  MAX_HEADLINE,
  MAX_LOGO_LENGTH,
  MAX_TAGLINE,
  MAX_URL_LENGTH,
  MODES,
} from "../domain/client-branding";
import { isValidRedirectUri, looksLikeUserId } from "../domain/client-rules";
import { PaginationQuerySchema, TotalSchema } from "./pagination";

const ClientId = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9-]{1,98}[a-z0-9]$/,
    "Use 3 to 100 lowercase letters, numbers, or hyphens, not starting or ending with a hyphen.",
  )
  .refine((value) => !looksLikeUserId(value), "A client ID cannot look like a user ID (a UUID).")
  .openapi({
    example: "acme-dashboard-web",
    description: "The OAuth client_id. Unique within the realm and immutable.",
  });
const Name = z.string().trim().min(1).max(100).openapi({ example: "Acme dashboard" });
const Description = z.string().trim().max(500);
const Protocol = z
  .enum(["oidc", "oauth2"])
  .openapi({ description: "`oidc` is OpenID Connect; `oauth2` is plain OAuth 2.0." });
const ClientType = z.enum(["confidential", "public"]).openapi({
  description:
    "Confidential clients keep a secret on a server. Public clients (SPAs, mobile apps) cannot, and must use PKCE.",
});
const Status = z.enum(["enabled", "disabled"]);
const ClientKind = z.enum(["application", "service"]).openapi({
  description:
    "`service` is a machine: a confidential client that only uses `client_credentials`. `application` is every other client. Omit for both.",
});
const GrantType = z.enum(["authorization_code", "refresh_token", "client_credentials"]);
const RedirectUri = z
  .string()
  .max(2048)
  .refine(
    isValidRedirectUri,
    "Use an https:// URL (http:// is allowed for localhost), or an app link such as com.example.app:/callback for a mobile app. No #fragment or wildcard.",
  );
const RedirectUris = z
  .array(RedirectUri)
  .max(20)
  .openapi({ description: "Where users may be sent after signing in. Exact match only." });
const GrantTypes = z.array(GrantType).max(3);

// What this client's sign-in pages look like. Every field is optional; a missing one falls back to the realm's design.
// Rejected, never cleaned up: a value that is accepted here is safe to put on a page (see domain/client-branding.ts).
export const ClientBrandingSchema = z
  .object({
    layout: z.enum(LAYOUTS).openapi({
      description:
        "`centered` is one card in the middle of the page. `split-left` and `split-right` put an image panel beside the form (hidden on phones).",
    }),
    mode: z.enum(MODES).openapi({ description: "`light` or `dark` always; `auto` follows the visitor's device." }),
    accentColor: z.string().regex(HEX_COLOR, "Use a #rrggbb color."),
    logoUrl: z
      .string()
      .max(MAX_LOGO_LENGTH, "Logos must be under about 150 KB.")
      .refine(isLogoValue, "Use an https:// image URL or a small inline PNG, JPEG, WebP or SVG.")
      .openapi({ description: "https URL or small data: image. Overrides the realm's logo." }),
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
  .openapi("ClientBranding");

export const ClientSchema = z
  .object({
    id: z.uuid(),
    realmId: z.uuid().openapi({ description: "The realm this client belongs to." }),
    clientId: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    protocol: Protocol,
    type: ClientType,
    status: Status,
    redirectUris: z.array(z.string()),
    grantTypes: z.array(GrantType),
    requirePkce: z.boolean(),
    branding: ClientBrandingSchema.nullable().openapi({
      description: "This client's sign-in page design, or null to use the realm's.",
    }),
    hasSecret: z.boolean(),
    secretLast4: z.string().nullable().openapi({
      description:
        "Last four characters of the secret, to tell secrets apart. The secret itself is never returned again.",
    }),
    secretRotatedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi("Client");

// There is no realmId in the inputs: the realm always comes from the URL.
export const CreateClientSchema = z
  .object({
    clientId: ClientId,
    name: Name,
    description: Description.optional(),
    protocol: Protocol.optional().openapi({ description: "Defaults to `oidc`." }),
    type: ClientType.optional().openapi({ description: "Defaults to `confidential`. Cannot be changed later." }),
    status: Status.optional().openapi({ description: "Defaults to `enabled`." }),
    redirectUris: RedirectUris.optional(),
    grantTypes: GrantTypes.optional().openapi({ description: "Defaults to `authorization_code` and `refresh_token`." }),
    requirePkce: z.boolean().optional().openapi({ description: "Defaults to true. Always true for public clients." }),
    branding: ClientBrandingSchema.nullable()
      .optional()
      .openapi({ description: "Sign-in page design. Omit or null to use the realm's." }),
  })
  .strict()
  .openapi("CreateClient");

// clientId, protocol, and type are fixed at creation.
export const UpdateClientSchema = z
  .object({
    name: Name,
    description: Description.nullable(),
    status: Status,
    redirectUris: RedirectUris,
    grantTypes: GrantTypes,
    requirePkce: z.boolean(),
    branding: ClientBrandingSchema.nullable().openapi({
      description: "Replaces the whole design; null clears it back to the realm's.",
    }),
  })
  .partial()
  .strict()
  .openapi("UpdateClient");

export const ClientWithSecretSchema = z
  .object({
    client: ClientSchema,
    secret: z
      .string()
      .nullable()
      .openapi({ description: "The client secret, shown only in this response. Null for public clients." }),
  })
  .openapi("ClientWithSecret");

export const ClientListQuerySchema = PaginationQuerySchema.extend({
  search: z.string().trim().max(40).optional().openapi({ description: "Matches part of the client ID or name." }),
  status: Status.optional(),
  protocol: Protocol.optional(),
  kind: ClientKind.optional(),
});

export const ClientSummaryQuerySchema = z.object({ kind: ClientKind.optional() });

export const ClientListSchema = z.object({ clients: z.array(ClientSchema), total: TotalSchema }).openapi("ClientList");

export const ClientSummarySchema = z
  .object({
    total: z.number().int(),
    enabled: z.number().int(),
    disabled: z.number().int(),
    oidc: z.number().int(),
    confidential: z.number().int(),
  })
  .openapi("ClientSummary");

export type Client = z.infer<typeof ClientSchema>;
export type CreateClient = z.infer<typeof CreateClientSchema>;
export type UpdateClient = z.infer<typeof UpdateClientSchema>;
export type ClientSummary = z.infer<typeof ClientSummarySchema>;
export type ClientKind = z.infer<typeof ClientKind>;
export type ClientListFilter = {
  search?: string;
  status?: Client["status"];
  protocol?: Client["protocol"];
  kind?: ClientKind;
  limit: number;
  offset: number;
};

export const ServiceScopesSchema = z
  .object({ scopes: z.array(z.string().trim().min(1).max(64)).max(20) })
  .strict()
  .openapi("ServiceScopes", {
    description:
      "What a confidential client may ask for with the client_credentials grant. Only names Authflared knows are accepted (service scopes in a normal realm, the admin scope in master). Empty means the grant yields nothing.",
  });

export const ServiceAccountListQuerySchema = PaginationQuerySchema.extend({
  search: ClientListQuerySchema.shape.search,
  status: Status.optional(),
});

export const ServiceAccountSchema = z
  .object({
    client: ClientSchema,
    scopes: z.array(z.string()).openapi({ description: "What it may ask for. Empty means it cannot get a token." }),
    roles: z
      .array(z.object({ id: z.uuid(), name: z.string() }))
      .openapi({ description: "The roles its token carries." }),
  })
  .openapi("ServiceAccount");

export const ServiceAccountListSchema = z
  .object({ serviceAccounts: z.array(ServiceAccountSchema), total: TotalSchema })
  .openapi("ServiceAccountList");
