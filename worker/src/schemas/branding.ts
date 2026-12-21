import { z } from "@hono/zod-openapi";

export const BrandingImageSchema = z
  .object({ url: z.string().openapi({ example: `/realms/acme/branding/${"0".repeat(64)}.jpg` }) })
  .openapi("BrandingImage");
