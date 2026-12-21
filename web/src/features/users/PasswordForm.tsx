import { useState, type FormEvent } from "react";
import { Check } from "lucide-react";
import { FormActions } from "@/components/Dialog";
import { FormField } from "@/components/ui";
import type { ApiResult } from "@/api/result";

/** Sets a user's password. The password is sent once and stored only as a salted hash, so it can never be shown again. */
export function PasswordForm({
  minLength,
  onSubmit,
  onDone,
  onCancel,
}: {
  minLength: number;
  onSubmit: (password: string) => Promise<ApiResult<null>>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState("");

  const errors = {
    password: password.length >= minLength ? "" : `Use at least ${minLength} characters.`,
    confirm: confirm === password ? "" : "The passwords don't match.",
  };
  const shown = (key: keyof typeof errors) => (submitted ? errors[key] : "");

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.values(errors).some(Boolean) || busy) return;
    setBusy(true);
    setServerError("");
    const result = await onSubmit(password);
    setBusy(false);
    if (result.ok) onDone();
    else setServerError(result.fields.password ?? result.message);
  };

  return (
    <form className="dialog-form" onSubmit={submit} noValidate>
      <p>Choose a new password for this person. Any sign-in lockout is cleared.</p>
      <FormField
        label="New password"
        secret
        autoFocus
        autoComplete="new-password"
        value={password}
        onChange={(event) => {
          setPassword(event.target.value);
          setServerError("");
        }}
        hint={`At least ${minLength} characters. It is stored as a salted hash and can't be viewed again.`}
        error={shown("password") || serverError}
      />
      <FormField
        label="Confirm password"
        secret
        autoComplete="new-password"
        value={confirm}
        onChange={(event) => setConfirm(event.target.value)}
        error={shown("confirm")}
      />
      <FormActions
        busy={busy}
        submitLabel={busy ? "Saving…" : "Set password"}
        submitIcon={<Check size={15} />}
        onCancel={onCancel}
      />
    </form>
  );
}
