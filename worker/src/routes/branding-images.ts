import { Hono } from "hono";
import { createApp, type AppEnv } from "../app";
import { uploadBrandingImageRoute } from "../contract/branding";
import {
  IMAGE_FILE,
  IMAGE_TYPES,
  imageKey,
  imagePath,
  MAX_IMAGE_BYTES,
  sniffImage,
  type ImageExtension,
} from "../domain/branding-image";
import { readLimited } from "../lib/read-limited";

export const brandingImageRoutes = createApp().openapi(uploadBrandingImageRoute, async (c) => {
  const bytes = await readLimited(c.req.raw, MAX_IMAGE_BYTES);
  if (!bytes)
    return c.json({ error: { code: "image_too_large" as const, message: "Photos must be 5 MB or smaller." } }, 413);
  const extension = sniffImage(bytes);
  if (!extension)
    return c.json({ error: { code: "unsupported_image" as const, message: "Use a PNG, JPEG or WebP image." } }, 415);
  // Named by content: uploading the same photo twice stores it once, and an address never changes what it shows.
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const file = `${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}.${extension}`;
  await c.env.BRANDING_IMAGES.put(imageKey(c.var.realm.id, file), bytes, {
    httpMetadata: { contentType: IMAGE_TYPES[extension] },
  });
  return c.json({ url: imagePath(c.var.realm.name, file) }, 201);
});

/** Public: the sign-in page shows these before anyone has signed in. */
export const brandingImageFileRoutes = new Hono<AppEnv>().get("/realms/:realm/branding/:file", async (c) => {
  const file = c.req.param("file");
  const object = IMAGE_FILE.test(file) ? await c.env.BRANDING_IMAGES.get(imageKey(c.var.realm.id, file)) : null;
  if (!object) return c.text("Not found", 404);
  return c.body(await object.arrayBuffer(), 200, {
    "Content-Type": IMAGE_TYPES[file.slice(file.lastIndexOf(".") + 1) as ImageExtension],
    "Cache-Control": "public, max-age=31536000, immutable",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
  });
});
