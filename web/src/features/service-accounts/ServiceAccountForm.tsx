import { useState, type FormEvent } from "react";
import { Check, Plus } from "lucide-react";
import type { ApiResult } from "@/api/result";
import { FormActions } from "@/components/Dialog";
import { Button, FormField, SecretBox } from "@/components/ui";
import { CLIENT_ID, CLIENT_ID_RULE } from "@/features/clients/ClientForm";
import type { Client, ClientWithSecret, CreateClientInput, UpdateClientInput } from "@/features/clients/useClients";
import { realmIssuer, slugify, useRealm } from "@/features/realms/realm";

/** Creates a service account, or edits one when `client` is given. What it may do is set separately, in Service access. */
export function ServiceAccountForm({
  client,
  onCreate,
  onUpdate,
  onSetAccess,
  onDone,
  onCancel,
}: {
  client?: Client;
  onCreate?: (input: CreateClientInput) => Promise<ApiResult<ClientWithSecret>>;
  onUpdate?: (patch: UpdateClientInput) => Promise<ApiResult<Client>>;
  onSetAccess?: (client: Client) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const realm = useRealm();
  const [name, setName] = useState(client?.name ?? "");
  const [customId, setCustomId] = useState<string | null>(null);
  const [description, setDescription] = useState(client?.description ?? "");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const [created, setCreated] = useState<ClientWithSecret | null>(null);

  const clientId = client?.clientId ?? customId ?? slugify(name).slice(0, 100).replace(/-$/, "");
  const errors = {
    name: name.trim() ? "" : "Enter a name.",
    clientId: !clientId ? "Enter a client ID." : CLIENT_ID.test(clientId) ? "" : CLIENT_ID_RULE,
  };
  const shown = (key: keyof typeof errors) => (submitted ? errors[key] : "") || server?.fields[key] || "";
  const general = server && !Object.keys(server.fields).length ? server.message : "";

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.values(errors).some(Boolean) || busy) return;
    setBusy(true);
    setServer(null);
    const result: ApiResult<ClientWithSecret | Client> = client
      ? await onUpdate!({ name: name.trim(), description: description.trim() || null })
      : await onCreate!({
          clientId,
          name: name.trim(),
          description: description.trim() || undefined,
          type: "confidential",
          grantTypes: ["client_credentials"],
        });
    setBusy(false);
    if (!result.ok)
      return setServer({
        message: result.message,
        fields: /already exists/.test(result.message) ? { clientId: result.message } : result.fields,
      });
    if (client) onDone();
    else setCreated(result.value as ClientWithSecret);
  };

  if (created)
    return (
      <div className="dialog-form">
        <p className="form-success" role="status">
          <Check size={16} aria-hidden="true" /> {created.client.name} is created.
        </p>
        <SecretBox label="Client ID" value={created.client.clientId} />
        <SecretBox label="Client secret" value={created.secret!} note="Copy it now. It won't be shown again." warn />
        <SecretBox label="Token endpoint" value={`${realmIssuer(realm)}/oauth/token`} />
        <p className="form-hint">It cannot get a token until you allow it a scope.</p>
        <div className="dialog-actions">
          <Button variant="secondary" onClick={onDone}>
            Done
          </Button>
          <Button onClick={() => onSetAccess!(created.client)}>Set access</Button>
        </div>
      </div>
    );

  return (
    <form className="dialog-form" onSubmit={submit} noValidate>
      {!client && <p>For a server, job or deploy that signs in as itself. No person can sign in with it.</p>}
      <FormField
        label="Name"
        autoFocus
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          setServer(null);
        }}
        placeholder="e.g. Billing worker"
        error={shown("name")}
      />
      <FormField
        label="Client ID"
        value={clientId}
        readOnly={Boolean(client)}
        disabled={Boolean(client)}
        onChange={(event) => {
          setCustomId(event.target.value);
          setServer(null);
        }}
        hint={client ? "Fixed once created." : "Generated from the name. It is the subject of the account's tokens."}
        error={shown("clientId")}
      />
      <FormField
        label="Description"
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        hint="Optional. Shown to administrators."
      />
      {general && (
        <p className="form-error" role="alert">
          {general}
        </p>
      )}
      <FormActions
        busy={busy}
        submitLabel={busy ? "Saving…" : client ? "Save changes" : "Create service account"}
        submitIcon={client ? <Check size={15} /> : <Plus size={15} />}
        onCancel={onCancel}
      />
    </form>
  );
}
