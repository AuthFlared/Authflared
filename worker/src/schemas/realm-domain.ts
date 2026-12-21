import { z } from "@hono/zod-openapi";
import { isEmailDomain } from "../domain/realm-domain-rules";
import { PaginationQuerySchema, TotalSchema } from "./pagination";

const Domain = z
  .string()
  .trim()
  .toLowerCase()
  .refine(
    isEmailDomain,
    "Use a domain name such as example.com: letters, numbers, hyphens and dots, with at least one dot.",
  )
  .openapi({
    example: "example.com",
    description: "An email domain. Everyone whose email ends in @<domain> is sent to this realm to sign in.",
  });

export const RealmDomainSchema = z
  .object({
    id: z.uuid(),
    realmId: z.uuid(),
    domain: Domain,
    createdAt: z.iso.datetime(),
  })
  .openapi("RealmDomain");

export const CreateRealmDomainSchema = z.object({ domain: Domain }).openapi("CreateRealmDomain");

export const RealmDomainListQuerySchema = PaginationQuerySchema;

export const RealmDomainListSchema = z
  .object({ domains: z.array(RealmDomainSchema), total: TotalSchema })
  .openapi("RealmDomainList");

export const DiscoverRequestSchema = z
  .object({
    email: z.string().trim().min(3).max(320).openapi({ example: "someone@example.com" }),
  })
  .openapi("DiscoverRequest");

export const DiscoverResultSchema = z
  .object({
    realm: z.string().openapi({ example: "acme-production" }),
    displayName: z.string(),
    issuer: z.url().openapi({ example: "https://auth.example.com/realms/acme-production" }),
    authorizationEndpoint: z
      .url()
      .openapi({ description: "Send the person here (with your client's usual parameters and login_hint=<email>)." }),
  })
  .openapi("DiscoverResult");

export type RealmDomain = z.infer<typeof RealmDomainSchema>;
export type CreateRealmDomain = z.infer<typeof CreateRealmDomainSchema>;
export type RealmDomainListFilter = z.infer<typeof RealmDomainListQuerySchema>;
