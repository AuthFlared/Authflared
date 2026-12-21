import { z } from "@hono/zod-openapi";

/** Every list endpoint takes these, so a client can page through any collection the same way. */
export const PaginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50).openapi({ description: "Items per page." }),
  offset: z.coerce.number().int().min(0).default(0).openapi({ description: "Items to skip." }),
});

/** Every list response carries this next to its items, so a client knows when it has reached the end. */
export const TotalSchema = z.number().int().openapi({ description: "Matches before limit and offset." });
