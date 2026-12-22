import { useEffect, useState } from "react";
import { api } from "@/api/client";
import { call } from "@/api/result";
import type { components } from "@/api/schema";

export type Version = components["schemas"]["Version"];

/** The running version and whether there is a newer one. Null until known; a failed check is not worth an error. */
export function useVersion(): Version | null {
  const [version, setVersion] = useState<Version | null>(null);
  useEffect(() => {
    let cancelled = false;
    void call(() => api.GET("/api/version")).then((result) => {
      if (!cancelled && result.ok) setVersion(result.value);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return version;
}
