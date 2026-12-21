import { useEffect, useState } from "react";
import { api } from "@/api/client";
import { initialsOf } from "@/lib/format";

/** Who is signed in, from /api/me. Shows a neutral placeholder until it loads. */
export function useAdmin() {
  const [admin, setAdmin] = useState({ name: "Administrator", email: "", initials: "A" });
  useEffect(() => {
    let live = true;
    api
      .GET("/api/me")
      .then(({ data }) => {
        if (live && data)
          setAdmin({ name: data.displayName, email: data.email, initials: initialsOf(data.displayName) });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return admin;
}
