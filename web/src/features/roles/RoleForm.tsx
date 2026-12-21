import { useState, type FormEvent } from "react";
import { Check, Plus } from "lucide-react";
import { FormActions } from "@/components/Dialog";
import { FormField } from "@/components/ui";
import type { ApiResult } from "@/api/result";
import type { Role } from "./useRoles";

const NAME = /^[a-z0-9][a-z0-9._-]*$/;

/** Creates a role, or (with `role`) edits its description: the name is fixed because applications' rules refer to it. */
export function RoleForm({
  role,
  onSubmit,
  onDone,
  onCancel,
}: {
  role?: Role;
  onSubmit: (values: { name: string; description: string }) => Promise<ApiResult<Role>>;
  onDone: (role: Role) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const editing = Boolean(role);

  const nameError = !name.trim()
    ? "Enter a role name."
    : NAME.test(name.trim())
      ? ""
      : "Use lowercase letters, numbers, dots, hyphens and underscores, starting with a letter or number.";
  const shownName =
    (submitted ? nameError : "") ||
    server?.fields.name ||
    (/already exists/.test(server?.message ?? "") ? server?.message : "") ||
    "";
  const general =
    server && !Object.keys(server.fields).length && !/already exists/.test(server.message) ? server.message : "";

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    if ((!editing && nameError) || busy) return;
    setBusy(true);
    setServer(null);
    const result = await onSubmit({ name: name.trim(), description: description.trim() });
    setBusy(false);
    if (result.ok) onDone(result.value);
    else setServer({ message: result.message, fields: result.fields });
  };

  return (
    <form className="dialog-form" onSubmit={submit} noValidate>
      <p>
        {editing
          ? "Update what this role is for. The name can't change, because applications' access rules refer to it."
          : "A role is a label you give to people, such as hr or marketing. Then you can limit an application to people who hold it."}
      </p>
      <FormField
        label="Role name"
        autoFocus={!editing}
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          setServer(null);
        }}
        placeholder="hr"
        disabled={editing}
        hint={editing ? undefined : "Lowercase, no spaces. Can't be changed later."}
        error={shownName}
      />
      <FormField
        label="Description"
        autoFocus={editing}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        placeholder="People operations"
        hint="Optional."
      />
      {general && (
        <p className="form-error" role="alert">
          {general}
        </p>
      )}
      <FormActions
        busy={busy}
        submitLabel={busy ? "Saving…" : editing ? "Save changes" : "Create role"}
        submitIcon={editing ? <Check size={15} /> : <Plus size={15} />}
        onCancel={onCancel}
      />
    </form>
  );
}
