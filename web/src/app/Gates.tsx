import { LockKeyhole, Plus, ShieldCheck } from "lucide-react";
import { Button, Spinner } from "@/components/ui";

export function RealmGate({
  loading,
  error,
  onRetry,
  onCreate,
}: {
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onCreate: () => void;
}) {
  if (loading)
    return (
      <section className="gate" aria-busy="true">
        <p role="status" className="loading-line">
          <Spinner />
          Loading realms…
        </p>
      </section>
    );
  if (error) {
    return (
      <section className="gate" aria-labelledby="gate-title">
        <span className="status-icon" aria-hidden="true">
          <ShieldCheck size={19} />
        </span>
        <h1 id="gate-title">Couldn't load realms</h1>
        <p role="alert">{error}</p>
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      </section>
    );
  }
  return (
    <section className="gate" aria-labelledby="gate-title">
      <span className="status-icon" aria-hidden="true">
        <ShieldCheck size={19} />
      </span>
      <h1 id="gate-title">Create your first realm</h1>
      <p>
        A realm is an isolated identity space with its own users, clients, and sign-in policy. Create one to get
        started.
      </p>
      <Button icon={<Plus size={16} />} onClick={onCreate}>
        Create realm
      </Button>
    </section>
  );
}

export function SignedOutPage({ onSignIn }: { onSignIn: () => void }) {
  return (
    <section className="signed-out" aria-labelledby="signed-out-title">
      <span className="status-icon" aria-hidden="true">
        <LockKeyhole size={19} />
      </span>
      <h1 id="signed-out-title">You're signed out</h1>
      <p>Sign in again to manage the realms and clients you have access to.</p>
      <Button onClick={onSignIn}>Sign in</Button>
    </section>
  );
}
