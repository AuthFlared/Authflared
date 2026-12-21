// Photos an administrator uploads for the sign-in page. They are served from this origin, the one that holds the admin and
// sign-in cookies, so only raster formats are allowed (an SVG opened directly would run script here), and the format is read
// from the bytes, never from what the uploader claims.

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" } as const;
export type ImageExtension = keyof typeof IMAGE_TYPES;

const FILE = "[0-9a-f]{64}\\.(png|jpg|webp)";
export const IMAGE_FILE = new RegExp(`^${FILE}$`);
const IMAGE_PATH = new RegExp(`^/realms/[a-z0-9][a-z0-9-]*/branding/${FILE}$`);

/** The address of an uploaded photo on this server, and nothing else. */
export const isUploadedImagePath = (value: string) => IMAGE_PATH.test(value);

export const imagePath = (realm: string, file: string) => `/realms/${realm}/branding/${file}`;
/** Keyed by the realm's id, so a realm re-created under an old name does not inherit its photos. */
export const imageKey = (realmId: string, file: string) => `branding/${realmId}/${file}`;

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) =>
  signature.every((byte, index) => bytes[offset + index] === byte);

export function sniffImage(bytes: Uint8Array): ImageExtension | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpg";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "webp";
  return null;
}
