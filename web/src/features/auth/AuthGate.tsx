import { useEffect, useState, type ReactNode } from "react";
import { LockKeyhole } from "lucide-react";
import { Button, Spinner } from "@/components/ui";
import { CALLBACK_PATH, completeSignIn, getAccessToken, startSignIn } from "./auth";

type Phase = { kind: "checking" } | { kind: "signed-in" } | { kind: "error"; message: string };

/** Renders its children only for a signed-in administrator. Anyone else is sent to the hosted sign-in page. */
export function AuthGate({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>({ kind: "checking" });

  useEffect(() => {
    let live = true;
    const settle = (next: Phase) => {
      if (live) setPhase(next);
    };
    (async () => {
      if (window.location.pathname === CALLBACK_PATH) {
        try {
          await completeSignIn(window.location.search);
        } catch (error) {
          return settle({ kind: "error", message: error instanceof Error ? error.message : "Sign-in failed." });
        }
        // The code in the address bar is spent; leave the callback URL so a reload does not replay it.
        window.history.replaceState({}, "", "/");
        return settle({ kind: "signed-in" });
      }
      if (await getAccessToken()) return settle({ kind: "signed-in" });
      await startSignIn();
    })();
    return () => {
      live = false;
    };
  }, []);

  if (phase.kind === "signed-in") return <>{children}</>;
  return (
    <section className="signed-out" aria-labelledby="gate-title" aria-live="polite">
      <span className="status-icon" aria-hidden="true">
        <LockKeyhole size={19} />
      </span>
      {phase.kind === "error" ? (
        <>
          <h1 id="gate-title">Couldn't sign you in</h1>
          <p>{phase.message}</p>
          <Button
            onClick={() => {
              window.history.replaceState({}, "", "/");
              void startSignIn();
            }}
          >
            Try again
          </Button>
        </>
      ) : (
        <>
          <h1 id="gate-title">Signing you in…</h1>
          <p className="loading-line">
            <Spinner />
            Taking you to the Authflared sign-in page.
          </p>
        </>
      )}
    </section>
  );
}
