import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Dialog } from "@/components/Dialog";
import { Button, FormField, SettingRow, SettingsCard, Switch } from "@/components/ui";
import type { Realm } from "./realm";
import type { ApiResult } from "@/api/result";

export function RealmLifecycleCard({
  realm,
  onSetStatus,
  onDelete,
}: {
  realm: Realm;
  onSetStatus: (status: "active" | "disabled") => Promise<ApiResult<Realm>>;
  onDelete: () => Promise<ApiResult<null>>;
}) {
  const disabled = realm.data.status === "disabled";
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const close = () => {
    setConfirming(false);
    setTyped("");
    setError("");
  };
  const toggle = async (checked: boolean) => {
    const result = await onSetStatus(checked ? "disabled" : "active");
    setError(result.ok ? "" : result.message);
  };
  const confirm = async () => {
    setBusy(true);
    const result = await onDelete();
    setBusy(false);
    if (result.ok) close();
    else setError(result.message);
  };

  return (
    <SettingsCard
      id="lifecycle"
      title="Danger zone"
      description="Disable or permanently delete this realm."
      icon={<Trash2 size={19} />}
    >
      <SettingRow
        title="Disable realm"
        description="Stops sign-ins and token requests for this realm. Data is kept, and you can enable it again."
        control={<Switch label="Disable realm" checked={disabled} onChange={(checked) => void toggle(checked)} />}
      />
      <SettingRow
        title="Delete realm"
        description="Permanently removes the realm and everything in it. This cannot be undone."
        control={
          <Button variant="danger" icon={<Trash2 size={15} />} onClick={() => setConfirming(true)}>
            Delete realm
          </Button>
        }
      />
      {error && !confirming && (
        <p className="form-error setting-error" role="alert">
          {error}
        </p>
      )}
      {confirming && (
        <Dialog title={`Delete ${realm.id}?`} onClose={close}>
          <form
            className="dialog-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (typed === realm.id) void confirm();
            }}
          >
            <p>
              This permanently deletes the realm <strong>{realm.id}</strong> and cannot be undone. Type the realm ID to
              confirm.
            </p>
            <FormField
              label="Realm ID"
              autoFocus
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              placeholder={realm.id}
              error={error}
            />
            <div className="dialog-actions">
              <Button variant="secondary" type="button" onClick={close}>
                Cancel
              </Button>
              <Button
                variant="danger"
                type="submit"
                disabled={typed !== realm.id}
                loading={busy}
                icon={<Trash2 size={15} />}
              >
                {busy ? "Deleting…" : "Delete realm"}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </SettingsCard>
  );
}
