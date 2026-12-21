import { useState, type FormEvent } from "react";
import { Check, Plus } from "lucide-react";
import { FormActions } from "@/components/Dialog";
import { FormField, ToggleRow } from "@/components/ui";
import type { ApiResult } from "@/api/result";
import type { User } from "./useUsers";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

type Values = { email: string; displayName: string; emailVerified: boolean };

/** One form for adding and editing a user. `user` switches it to edit mode. */
export function UserForm({
  user,
  onSubmit,
  onDone,
  onCancel,
}: {
  user?: User;
  onSubmit: (values: { email: string; displayName?: string; emailVerified: boolean }) => Promise<ApiResult<User>>;
  onDone: (user: User) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<Values>({
    email: user?.email ?? "",
    displayName: user?.displayName ?? "",
    emailVerified: user?.emailVerified ?? false,
  });
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const editing = Boolean(user);

  const set = <K extends keyof Values>(key: K, value: Values[K]) => {
    setValues((current) => ({ ...current, [key]: value }));
    setServer(null);
  };
  const errors = {
    email: !values.email.trim()
      ? "Enter an email address."
      : EMAIL.test(values.email.trim())
        ? ""
        : "Enter a valid email address.",
    displayName: editing && !values.displayName.trim() ? "Enter a name." : "",
  };
  const shown = (key: keyof typeof errors) => (submitted ? errors[key] : "") || server?.fields[key] || "";
  // A duplicate email comes back as a plain message, not a field issue, so show it on the email field.
  const emailTaken = server && /already exists/.test(server.message) ? server.message : "";
  const general = server && !Object.keys(server.fields).length && !emailTaken ? server.message : "";

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.values(errors).some(Boolean) || busy) return;
    setBusy(true);
    setServer(null);
    const result = await onSubmit({
      email: values.email.trim(),
      displayName: values.displayName.trim() || undefined,
      emailVerified: values.emailVerified,
    });
    setBusy(false);
    if (result.ok) onDone(result.value);
    else setServer({ message: result.message, fields: result.fields });
  };

  return (
    <form className="dialog-form" onSubmit={submit} noValidate>
      <p>
        {editing
          ? "Update this person's profile. Their status and MFA are managed from the table."
          : "Add someone to this realm. They are invited and can sign in once they accept."}
      </p>
      <FormField
        label="Email address"
        type="email"
        autoFocus
        value={values.email}
        onChange={(event) => set("email", event.target.value)}
        placeholder="name@company.com"
        error={shown("email") || emailTaken}
      />
      <FormField
        label="Display name"
        value={values.displayName}
        onChange={(event) => set("displayName", event.target.value)}
        placeholder={editing ? undefined : "Defaults to the part before the @"}
        hint={editing ? undefined : "Optional."}
        error={shown("displayName")}
      />
      <ToggleRow
        label="Email verified"
        description="Mark the address as confirmed, for example when imported from another system."
        checked={values.emailVerified}
        onChange={(checked) => set("emailVerified", checked)}
      />
      {general && (
        <p className="form-error" role="alert">
          {general}
        </p>
      )}
      <FormActions
        busy={busy}
        submitLabel={busy ? "Saving…" : editing ? "Save changes" : "Send invitation"}
        submitIcon={editing ? <Check size={15} /> : <Plus size={15} />}
        onCancel={onCancel}
      />
    </form>
  );
}
