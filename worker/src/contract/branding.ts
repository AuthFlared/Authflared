import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, notFoundResponse } from "../schemas/error";
import { IMAGE_TYPES } from "../domain/branding-image";
import { BrandingImageSchema } from "../schemas/branding";
import { adminResponses, json, realmParams } from "./common";

// The OpenAPI contract for sign-in page photos. Handlers live in routes/branding-images.ts.
const binary = { schema: z.string().openapi({ format: "binary" }) };

export const uploadBrandingImageRoute = createRoute({
  method: "post",
  path: "/api/realms/{realm}/branding/images",
  operationId: "uploadBrandingImage",
  tags: ["Realms"],
  summary: "Upload a sign-in page photo",
  description:
    "The body is the image itself: PNG, JPEG or WebP, up to 5 MB. Put the returned `url` in the `heroImageUrl` of a realm's or client's branding.",
  request: {
    params: realmParams,
    body: { required: true, content: Object.fromEntries(Object.values(IMAGE_TYPES).map((type) => [type, binary])) },
  },
  responses: {
    ...adminResponses,
    201: { description: "Where the photo is served.", ...json(BrandingImageSchema) },
    404: notFoundResponse,
    413: { description: "The image is too large.", ...json(ErrorSchema) },
    415: { description: "Not a PNG, JPEG or WebP image.", ...json(ErrorSchema) },
  },
});
