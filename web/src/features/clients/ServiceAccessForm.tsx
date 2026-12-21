import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { FormActions } from "@/components/Dialog";
import { CheckboxGroup, LoadingState } from "@/components/ui";
import { fetchAllRoles, serviceClientRoles, type Role } from "@/features/roles/useRoles";
import { scopesFor, serviceScopes } from "./serviceAccess";

const same = (a: string[], b: string[]) => a.length === b.length && a.every((item) => b.includes(item));

/**
 * What a service client (a machine) may do: the scopes it may ask for, and the roles that go into its token.
 * Nobody signs in with it, so unlike an application this is not "who can use it".
 */
export function ServiceAccessForm({
  realm,
  clientRowId,
  onDone,
  onCancel,
}: {
  realm: string;
  clientRowId: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [allRoles, setAllRoles] = useState<Role[]>([]);
  const [scopes, setScopes] = useState<string[]>([]);
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [before, setBefore] = useState<{ scopes: string[]; roleIds: string[] }>({ scopes: [], roleIds: [] });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      fetchAllRoles(realm),
      serviceScopes.get(realm, clientRowId),
      serviceClientRoles.get(realm, clientRowId),
    ]).then(([roles, held, assigned]) => {
      if (cancelled) return;
      const failed = [roles, held, assigned].find((result) => !result.ok);
      if (failed && !failed.ok) return setError(failed.message);
      if (!roles.ok || !held.ok || !assigned.ok) return;
      const ids = assigned.value.map((role) => role.id);
      setAllRoles(roles.value);
      setScopes(held.value);
      setRoleIds(ids);
      setBefore({ scopes: held.value, roleIds: ids });
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [realm, clientRowId]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    // Scopes first: they are what the API checks hardest. Only what changed is sent.
    if (!same(scopes, before.scopes)) {
      const result = await serviceScopes.set(realm, clientRowId, scopes);
      if (!result.ok) {
        setBusy(false);
        return setError(result.message);
      }
      setBefore((current) => ({ ...current, scopes }));
    }
    if (!same(roleIds, before.roleIds)) {
      const result = await serviceClientRoles.set(realm, clientRowId, roleIds);
      if (!result.ok) {
        setBusy(false);
        return setError(result.message);
      }
    }
    setBusy(false);
    onDone();
  };

  if (!loaded && !error) return <LoadingState>Loading access…</LoadingState>;
  return (
    <form className="dialog-form" onSubmit={submit} noValidate>
      {loaded && (
        <>
          <CheckboxGroup
            label="Scopes it may ask for"
            hint="A service client gets nothing until a scope is allowed here. Untick them all to stop it getting tokens."
            options={scopesFor(realm).map((scope) => ({
              value: scope.name,
              label: scope.label,
              description: scope.description,
            }))}
            value={scopes}
            onChange={setScopes}
          />
          {allRoles.length === 0 ? (
            <p>This realm has no roles yet. Create roles on the Roles page, then give them to this client here.</p>
          ) : (
            <CheckboxGroup
              label="Roles in its token"
              hint="The services it calls check these roles to decide what it may do, for example whether it may send mail."
              options={allRoles.map((role) => ({
                value: role.id,
                label: role.name,
                ...(role.description ? { description: role.description } : {}),
              }))}
              value={roleIds}
              onChange={setRoleIds}
            />
          )}
        </>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {loaded && (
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
