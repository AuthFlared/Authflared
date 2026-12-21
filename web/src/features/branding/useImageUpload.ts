import { useState } from "react";
import { api } from "@/api/client";

export const PHOTO_TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

/** Uploads a sign-in page photo to a realm and answers with the address to put in the design, or null with `error` set. */
export function useImageUpload(realm: string | undefined) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  const upload = async (file: File): Promise<string | null> => {
    if (!realm) return null;
    setError("");
    if (!PHOTO_TYPES.includes(file.type)) {
      setError("Use a PNG, JPEG or WebP image.");
      return null;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      setError("Photos must be 5 MB or smaller.");
      return null;
    }
    setUploading(true);
    try {
      const { data, error: failure } = await api.POST("/api/realms/{realm}/branding/images", {
        params: { path: { realm } },
        // The body is the file itself, so the client must not turn it into JSON.
        body: file as unknown as string,
        bodySerializer: (body) => body,
        headers: { "Content-Type": file.type },
      });
      if (data) return data.url;
      setError(failure?.error.message ?? "The upload failed.");
    } catch {
      setError("The upload failed. Check your connection and try again.");
    } finally {
      setUploading(false);
    }
    return null;
  };

  return { upload, uploading, error };
}
