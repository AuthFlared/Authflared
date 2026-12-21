import { useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { FormActions } from "@/components/Dialog";
import { FormField } from "@/components/ui";
import { REALM_NAME, slugify, type Realm } from "./realm";
import type { ApiResult } from "@/api/result";
import type { CreateRealmInput } from "./useRealms";

export function CreateRealmForm({
  onCreate,
  onDone,
  onCancel,
}: {
  onCreate: (input: CreateRealmInput) => Promise<ApiResult<Realm>>;
  onDone: (realm: Realm) => void;
  onCancel: () => void;
}) {
  const [displayName, setDisplayName] = useState("");
  const [customName, setCustomName] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<{ message: string; fields: Record<string, string> } | null>(null);

  const name = customName ?? slugify(displayName).slice(0, 63).replace(/-$/, "");
  const errors = {
    displayName: displayName.trim() ? "" : "Enter a realm name.",
    name: !name
      ? "Enter a realm ID."
      : REALM_NAME.test(name)
        ? ""
        : "Use 3 to 63 lowercase letters, numbers, or hyphens, not starting or ending with a hyphen.",
  };
  const shown = (key: keyof typeof errors) => (submitted ? errors[key] : "") || server?.fields[key] || "";
  // A server failure that is not about a field (network down, 500) is shown above the buttons.
  const general =
    server && !Object.keys(server.fields).length && !/already exists/.test(server.message) ? server.message : "";

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.values(errors).some(Boolean) || busy) return;
    setBusy(true);
    setServer(null);
    const result = await onCreate({ name, displayName: displayName.trim() });
    setBusy(false);
    if (result.ok) onDone(result.value);
    else
      setServer({
        message: result.message,
        fields: /already exists/.test(result.message) ? { name: result.message } : result.fields,
      });
  };

  return (
    <form className="dialog-form" onSubmit={submit} noValidate>
      <p>A realm is an isolated identity space with its own users, clients, keys, and sign-in policy.</p>
      <FormField
        label="Realm name"
        autoFocus
        value={displayName}
        onChange={(event) => {
          setDisplayName(event.target.value);
          setServer(null);
        }}
        placeholder="e.g. Customer portal"
        hint="Shown in the switcher. You can change it later."
        error={shown("displayName")}
      />
      <FormField
        label="Realm ID"
        value={name}
        onChange={(event) => {
          setCustomName(event.target.value);
          setServer(null);
        }}
        hint="Part of the issuer URL. It cannot be changed after creation."
        error={shown("name")}
      />
      {general && (
        <p className="form-error" role="alert">
          {general}
        </p>
      )}
      <FormActions
        busy={busy}
        submitLabel={busy ? "Creating…" : "Create realm"}
        submitIcon={<Plus size={15} />}
        onCancel={onCancel}
      />
    </form>
  );
}
