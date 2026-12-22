import { useState } from "react";
import { KeyRound, RefreshCw } from "lucide-react";
import type { ApiResult } from "@/api/result";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  Button,
  EmptyState,
  LoadingState,
  SelectField,
  SettingRow,
  SettingsCard,
  StatusPill,
  TextButton,
} from "@/components/ui";
import type { Realm } from "@/features/realms/realm";
import type { UpdateRealmInput } from "@/features/realms/useRealms";
import { useSigningKeys, type SigningKey } from "./useSigningKeys";

const ROTATION_DAYS = [30, 90, 180, 365];
const STATUS = {
  signing: { tone: "success", label: "Signing" },
  waiting: { tone: "warn", label: "Waiting" },
  retiring: { tone: "muted", label: "Retiring" },
} as const;

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const explain = (key: SigningKey) => {
  if (key.status === "waiting") return `Published. Starts signing ${when(key.signsFrom)}.`;
  if (key.status === "retiring") return `Only checks tokens it already signed. Removed ${when(key.removedAt!)}.`;
  return key.signsUntil
    ? `Signs until ${when(key.signsUntil)}, then removed ${when(key.removedAt!)}.`
    : `Signing since ${when(key.signsFrom)}.`;
};

/** The realm's token-signing keys: what is published now, rotating without downtime, and replacing a leaked key. */
export function SigningKeysCard({
  realm,
  onSave,
}: {
  realm: Realm;
  onSave: (patch: UpdateRealmInput) => Promise<ApiResult<Realm>>;
}) {
  const { keys, loading, error, hasMore, loadMore, reload, rotate, replace } = useSigningKeys(realm.id);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState("");
  const days = realm.data.signingKeyRotationDays;
  const waiting = keys.some((key) => key.status === "waiting");

  return (
    <SettingsCard
      id="signing-keys"
      title="Signing keys"
      description="The keys that sign this realm's tokens. Applications check tokens against them."
      icon={<KeyRound size={19} />}
    >
      {error ? (
        <EmptyState>
          <span role="alert">{error}</span> <TextButton onClick={() => void reload()}>Try again</TextButton>
        </EmptyState>
      ) : keys.length === 0 ? (
        loading ? (
          <LoadingState>Loading signing keys…</LoadingState>
        ) : (
          <EmptyState>No key yet. The first one is created when an application first needs it.</EmptyState>
        )
      ) : (
        <ul className="signing-keys" aria-label="Signing keys">
          {keys.map((key) => (
            <li key={key.id}>
              <div>
                <code title={key.id}>{key.id.slice(0, 12)}…</code>
                <small>{explain(key)}</small>
              </div>
              <StatusPill tone={STATUS[key.status].tone}>{STATUS[key.status].label}</StatusPill>
            </li>
          ))}
          {hasMore && (
            <li>
              <TextButton onClick={() => void loadMore()}>Load more</TextButton>
            </li>
          )}
        </ul>
      )}
      <SettingRow
        title="Rotate"
        description={
          waiting
            ? "A new key is waiting to take over. You can rotate again once it signs."
            : "A new key takes over in 10 minutes. Nobody is signed out."
        }
        control={
          <Button
            variant="secondary"
            icon={<RefreshCw size={15} />}
            loading={busy}
            disabled={waiting}
            onClick={async () => {
              setBusy(true);
              const result = await rotate();
              setBusy(false);
              setProblem(result.ok ? "" : result.message);
            }}
          >
            Rotate key
          </Button>
        }
      />
      <SettingRow
        title="Rotate automatically"
        description="Checked once a day. Leave off if an application has the key copied into its settings."
        control={
          <SelectField
            label="Rotate automatically"
            value={days ?? ""}
            onChange={async (event) => {
              const value = event.target.value;
              const result = await onSave({ signingKeyRotationDays: value ? Number(value) : null });
              setProblem(result.ok ? "" : result.message);
            }}
          >
            <option value="">Off</option>
            {(days === null || ROTATION_DAYS.includes(days)
              ? ROTATION_DAYS
              : [...ROTATION_DAYS, days].sort((a, b) => a - b)
            ).map((option) => (
              <option key={option} value={option}>
                Every {option} days
              </option>
            ))}
          </SelectField>
        }
      />
      <SettingRow
        title="Replace now"
        description="Only for a leaked key. Every token already issued stops working."
        control={
          <Button variant="danger" onClick={() => setConfirming(true)}>
            Replace now
          </Button>
        }
      />
      {problem && (
        <p className="form-error setting-error" role="alert">
          {problem}
        </p>
      )}
      {confirming && (
        <ConfirmDialog
          title={`Replace the signing keys of ${realm.id}?`}
          confirmLabel="Replace keys now"
          onClose={() => setConfirming(false)}
          onConfirm={async () => {
            const result = await replace();
            if (result.ok) setProblem("");
            return result;
          }}
        >
          Every key is deleted and a new one signs at once. Access tokens and ID tokens already issued stop working, so
          applications see errors until they get new ones. Applications without refresh tokens have to sign people in
          again. For a routine change, use <strong>Rotate key</strong> instead.
        </ConfirmDialog>
      )}
    </SettingsCard>
  );
}
