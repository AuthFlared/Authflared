import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { Button, ListInput, LoadingState } from "@/components/ui";
import { MAX_ROLE_PERMISSIONS, permissionProblem, rolePermissions, type Role } from "./useRoles";

/** What a role may do. Permissions are strings a service defines and checks; Authflared stores them and never interprets them. */
export function RolePermissionsPanel({
  realm,
  role,
  onSaved,
}: {
  realm: string;
  role: Role;
  onSaved: (message: string) => void;
}) {
  const [before, setBefore] = useState<string[] | null>(null);
  const [values, setValues] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void rolePermissions.get(realm, role.id).then((result) => {
      if (cancelled) return;
      if (!result.ok) return setError(result.message);
      setBefore(result.value);
      setValues(result.value);
    });
    return () => {
      cancelled = true;
    };
  }, [realm, role.id]);

  if (before === null) return <LoadingState>{error || "Loading permissions…"}</LoadingState>;

  const same = values.length === before.length && values.every((value) => before.includes(value));
  const tooMany = values.length > MAX_ROLE_PERMISSIONS;

  const save = async () => {
    setBusy(true);
    setError("");
    const result = await rolePermissions.set(realm, role.id, values);
    setBusy(false);
    if (!result.ok) return setError(result.message);
    setBefore(result.value);
    setValues(result.value);
    onSaved(`${role.name}: ${result.value.length} ${result.value.length === 1 ? "permission" : "permissions"} saved.`);
  };

  return (
    <div className="tab-panel">
      <ListInput
        label="Permissions"
        placeholder="com.example.inspections.read-inspections:all"
        hint="One at a time, or paste several separated by commas or new lines. A trailing .* or :* grants everything under that prefix; * alone grants everything."
        values={values}
        onChange={(next) => {
          setValues(next);
          setError("");
        }}
        validate={permissionProblem}
        error={tooMany ? `A role can grant at most ${MAX_ROLE_PERMISSIONS} permissions.` : ""}
      />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="panel-footer">
        <span className="pending-summary" aria-live="polite">
          {same ? `${before.length} granted.` : "Unsaved changes."} Services see a change within a minute or so.
        </span>
        <div className="dialog-actions" style={{ margin: 0 }}>
          <Button variant="secondary" type="button" disabled={same || busy} onClick={() => setValues(before)}>
            Discard
          </Button>
          <Button
            type="button"
            icon={<Check size={15} />}
            loading={busy}
            disabled={same || tooMany}
            onClick={() => void save()}
          >
            {busy ? "Saving…" : "Save permissions"}
          </Button>
        </div>
      </div>
    </div>
  );
}
