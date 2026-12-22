import { useState } from "react";
import { TextButton } from "@/components/ui";
import type { Version } from "./useVersion";

const DISMISSED_KEY = "authflared:dismissed-update";
const HOW_TO = "https://github.com/Authflared/Authflared#updating";

const readDismissed = () => {
  try {
    return window.localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
};

/** Tells administrators about a newer release. An ordinary one can be dismissed; a security fix stays until it is installed. */
export function UpdateNotice({ version }: { version: Version | null }) {
  const [dismissed, setDismissed] = useState(readDismissed);
  if (!version?.updateAvailable || !version.latest) return null;
  if (!version.securityUpdate && dismissed === version.latest) return null;

  const dismiss = () => {
    setDismissed(version.latest);
    try {
      window.localStorage.setItem(DISMISSED_KEY, version.latest ?? "");
    } catch {
      // Storage can be blocked; the notice then stays away for this visit only.
    }
  };
  return (
    <section className={`update-notice${version.securityUpdate ? " is-security" : ""}`} aria-label="Update available">
      <p>
        <strong>
          {version.securityUpdate ? "Security update available" : "Update available"}: Authflared {version.latest}
        </strong>
        <span>You are running {version.version}.</span>
      </p>
      <div>
        <a href={HOW_TO} target="_blank" rel="noreferrer">
          How to update
        </a>
        {version.releaseUrl && (
          <a href={version.releaseUrl} target="_blank" rel="noreferrer">
            What changed
          </a>
        )}
        {!version.securityUpdate && <TextButton onClick={dismiss}>Dismiss</TextButton>}
      </div>
    </section>
  );
}
