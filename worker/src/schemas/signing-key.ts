import { z } from "@hono/zod-openapi";
import { PaginationQuerySchema, TotalSchema } from "./pagination";

export const SigningKeySchema = z
  .object({
    id: z.string().openapi({ description: "The key id (`kid`) in the header of every token it signs." }),
    status: z.enum(["waiting", "signing", "retiring"]).openapi({
      description:
        "`waiting`: published, not signing yet. `signing`: signs every new token. `retiring`: only checks tokens it already signed.",
    }),
    createdAt: z.iso.datetime(),
    signsFrom: z.iso.datetime(),
    signsUntil: z.iso.datetime().nullable().openapi({ description: "Null while it has no successor." }),
    removedAt: z.iso
      .datetime()
      .nullable()
      .openapi({ description: "When it stops being published and accepted. Null while it has no successor." }),
  })
  .openapi("SigningKey");

export const SigningKeyListSchema = z
  .object({ signingKeys: z.array(SigningKeySchema), total: TotalSchema })
  .openapi("SigningKeyList");
export const SigningKeyListQuerySchema = PaginationQuerySchema;

export type SigningKey = z.infer<typeof SigningKeySchema>;
