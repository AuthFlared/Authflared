import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { FormActions } from "@/components/Dialog";
import { CheckboxGroup, LoadingState } from "@/components/ui";
import type { ApiResult } from "@/api/result";
import { clientRoles, fetchAllRoles, type Role } from "./useRoles";

/**
 * Loads every role in the realm and the ones currently selected, lets the administrator tick some, and saves the result.
 * Used for "the roles a client requires". (Giving roles to people is done only from a role's manager on the Roles page.)
 */
function RolePicker({
  realm,
  loadSelected,
  save,
  label,
  hint,
  emptyHint,
  onDone,
  onCancel,
}: {
  realm: string;
  loadSelected: () => Promise<ApiResult<Role[]>>;
  save: (selected: string[], before: string[]) => Promise<ApiResult<unknown>>;
  label: string;
  hint: string;
  emptyHint: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [all, setAll] = useState<Role[] | null>(null);
  const [before, setBefore] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([fetchAllRoles(realm), loadSelected()]).then(([roles, current]) => {
      if (cancelled) return;
      if (!roles.ok) return setError(roles.message);
      if (!current.ok) return setError(current.message);
      const ids = current.value.map((role) => role.id);
      setAll(roles.value);
      setBefore(ids);
      setSelected(ids);
    });
    return () => {
      cancelled = true;
    };
    // loadSelected is a fresh closure on every render of the caller; the dialog loads once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [realm]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    const result = await save(selected, before);
    setBusy(false);
    if (result.ok) onDone();
    else setError(result.message);
  };

  if (all === null && !error) return <LoadingState>Loading roles…</LoadingState>;
  return (
    <form className="dialog-form" onSubmit={submit} noValidate>
      {all && all.length === 0 ? (
        <p>{emptyHint}</p>
      ) : (
        all && (
          <CheckboxGroup
            label={label}
            hint={hint}
            options={all.map((role) => ({
              value: role.id,
              label: role.name,
              ...(role.description ? { description: role.description } : {}),
            }))}
            value={selected}
            onChange={setSelected}
          />
        )
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {all && all.length > 0 && (
        <FormActions
          busy={busy}
          submitLabel={busy ? "Saving…" : "Save"}
          submitIcon={<Check size={15} />}
          onCancel={onCancel}
        />
      )}
    </form>
  );
}

/** Ticks the roles a client requires. None ticked means everyone in the realm may use it. */
export function ClientRolesForm({
  realm,
  clientId,
  onDone,
  onCancel,
}: {
  realm: string;
  clientId: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  return (
    <RolePicker
      realm={realm}
      label="Required roles"
      hint="A person needs at least one of the ticked roles to sign in. Tick none to let everyone in this realm use it."
      emptyHint="This realm has no roles yet, so everyone can use this application. Create a role on the Roles page first."
      loadSelected={() => clientRoles.get(realm, clientId)}
      save={(selected) => clientRoles.set(realm, clientId, selected)}
      onDone={onDone}
      onCancel={onCancel}
    />
  );
}
