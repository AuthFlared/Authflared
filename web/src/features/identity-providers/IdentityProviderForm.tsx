import { useState, type FormEvent } from "react";
import { Check, Plus } from "lucide-react";
import { FormActions } from "@/components/Dialog";
import { FormField, SecretBox, SelectField, ToggleRow } from "@/components/ui";
import type { ApiResult } from "@/api/result";
import type {
  CreateIdentityProviderInput,
  IdentityProvider,
  UpdateIdentityProviderInput,
} from "./useIdentityProviders";

// What the console offers. All of them are OpenID Connect: the preset only fills in the issuer and the button's name. The Worker
// recognises Google and Microsoft from the issuer and draws their mark on the sign-in button.
type Preset = { id: string; label: string; alias: string; issuer: string | null; tenant?: boolean; help: string };
export const PRESETS: Preset[] = [
  {
    id: "google",
    label: "Google",
    alias: "google",
    issuer: "https://accounts.google.com",
    help: "Create an OAuth client (Web application) in the Google Cloud console, then paste its client ID and secret.",
  },
  {
    id: "microsoft",
    label: "Microsoft Entra ID",
    alias: "microsoft",
    issuer: null,
    tenant: true,
    help: "Register an app in Microsoft Entra ID. Entra does not send a verified-email claim by default, so people can only sign in if you add it as an optional claim.",
  },
  {
    id: "oidc",
    label: "Other OpenID Connect",
    alias: "sso",
    issuer: null,
    help: "Okta, Auth0, Keycloak or any provider that publishes /.well-known/openid-configuration. Use its issuer URL.",
  },
];

const ALIAS = /^[a-z0-9][a-z0-9-]*$/;
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

type Props = {
  /** Set to edit: the alias and type are fixed, and the secret is optional. */
  provider?: IdentityProvider;
  existingAliases: string[];
  onCreate: (input: CreateIdentityProviderInput) => Promise<ApiResult<IdentityProvider>>;
  onUpdate: (id: string, patch: UpdateIdentityProviderInput) => Promise<ApiResult<IdentityProvider>>;
  onDone: (provider: IdentityProvider, created: boolean) => void;
  onCancel: () => void;
};

export function IdentityProviderForm({ provider, existingAliases, onCreate, onUpdate, onDone, onCancel }: Props) {
  const editing = Boolean(provider);
  const [presetId, setPresetId] = useState(PRESETS[0].id);
  const preset = PRESETS.find((item) => item.id === presetId) ?? PRESETS[0];
  const [displayName, setDisplayName] = useState(provider?.displayName ?? "");
  const [customAlias, setCustomAlias] = useState<string | null>(null);
  const [tenant, setTenant] = useState("");
  const [issuerText, setIssuerText] = useState(provider?.issuer ?? "");
  const [clientId, setClientId] = useState(provider?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [scopes, setScopes] = useState(provider?.scopes ?? "openid email profile");
  const [allowSignUp, setAllowSignUp] = useState(provider?.allowSignUp ?? false);
  const [enabled, setEnabled] = useState((provider?.status ?? "enabled") === "enabled");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const [created, setCreated] = useState<IdentityProvider | null>(null);

  const name = displayName.trim() || preset.label;
  let freeAlias = slug(name) || preset.alias;
  const base = freeAlias;
  for (let n = 2; existingAliases.includes(freeAlias); n += 1) freeAlias = `${base}-${n}`;
  const alias = provider?.alias ?? customAlias ?? freeAlias;
  const issuer = provider
    ? issuerText.trim()
    : preset.tenant
      ? tenant.trim()
        ? `https://login.microsoftonline.com/${tenant.trim()}/v2.0`
        : ""
      : (preset.issuer ?? issuerText.trim());
  const issuerChanged = editing && issuer !== provider?.issuer;
  const secretRequired = !editing || issuerChanged || clientId.trim() !== provider?.clientId;

  const errors = {
    alias: !ALIAS.test(alias)
      ? "Use lowercase letters, numbers and hyphens."
      : !editing && existingAliases.includes(alias)
        ? `${alias} is already connected.`
        : "",
    tenant: preset.tenant && !editing && !tenant.trim() ? "Enter your Microsoft tenant ID or domain." : "",
    issuer:
      !preset.tenant && !/^https:\/\/[^\s/]+\.[^\s/]+/.test(issuer) ? "Enter the provider's https:// issuer URL." : "",
    clientId: !clientId.trim() ? "Enter the client ID from the provider." : "",
    clientSecret:
      secretRequired && !clientSecret
        ? editing
          ? "Enter the client secret again: the issuer or client ID changed."
          : "Enter the client secret from the provider."
        : "",
  };
  const hasErrors = Object.values(errors).some(Boolean);
  const shown = (field: keyof typeof errors) => (submitted ? errors[field] : "") || server?.fields[field] || "";

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    if (hasErrors || busy) return;
    setBusy(true);
    setServer(null);
    const result = provider
      ? await onUpdate(provider.id, {
          displayName: name,
          issuer,
          clientId: clientId.trim(),
          scopes,
          allowSignUp,
          status: enabled ? "enabled" : "disabled",
          ...(clientSecret ? { clientSecret } : {}),
        })
      : await onCreate({
          alias,
          displayName: name,
          issuer,
          clientId: clientId.trim(),
          clientSecret,
          scopes,
          allowSignUp,
          status: enabled ? "enabled" : "disabled",
        });
    setBusy(false);
    if (!result.ok) return setServer({ message: result.message, fields: result.fields });
    if (editing) onDone(result.value, false);
    else setCreated(result.value);
  };

  if (created)
    return (
      <div className="dialog-form">
        <p className="form-success" role="status">
          <Check size={16} aria-hidden="true" /> {created.displayName} is connected.
        </p>
        <SecretBox
          label="Redirect URI"
          value={created.redirectUri}
          note={`Add this to ${created.displayName}'s allowed redirect URIs. Until you do, the provider will refuse to send people back.`}
        />
        <p>A “Sign in with {created.displayName}” button now appears on this realm's sign-in page.</p>
        <div className="dialog-actions">
          <button type="button" className="button" onClick={() => onDone(created, true)}>
            Done
          </button>
        </div>
      </div>
    );

  const general = server && !Object.keys(server.fields).length ? server.message : "";
  return (
    <form className="dialog-form" onSubmit={submit} noValidate>
      <p>Let people sign in to this realm with an account from another provider.</p>
      {!editing && (
        <>
          <SelectField
            visibleLabel
            label="Provider"
            value={presetId}
            onChange={(event) => {
              setPresetId(event.target.value);
              setDisplayName("");
              setCustomAlias(null);
            }}
          >
            {PRESETS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </SelectField>
          <p className="field-help">{preset.help}</p>
        </>
      )}
      <FormField
        label="Button label"
        value={displayName}
        onChange={(event) => setDisplayName(event.target.value)}
        placeholder={preset.label}
        hint="The button reads “Sign in with …”."
      />
      {!editing && preset.tenant && (
        <FormField
          label="Tenant ID or domain"
          value={tenant}
          onChange={(event) => setTenant(event.target.value)}
          placeholder="contoso.onmicrosoft.com"
          error={shown("tenant")}
        />
      )}
      {(editing || (!preset.tenant && !preset.issuer)) && (
        <FormField
          label="Issuer URL"
          value={issuerText}
          onChange={(event) => setIssuerText(event.target.value)}
          placeholder="https://login.example.com"
          hint="The address that serves /.well-known/openid-configuration."
          error={shown("issuer")}
        />
      )}
      <FormField
        label="Client ID"
        value={clientId}
        onChange={(event) => setClientId(event.target.value)}
        error={shown("clientId")}
      />
      <FormField
        label="Client secret"
        secret
        value={clientSecret}
        onChange={(event) => setClientSecret(event.target.value)}
        hint={
          editing
            ? "Leave empty to keep the current secret. It is never shown again."
            : "Stored encrypted. It is never shown again."
        }
        error={shown("clientSecret")}
      />
      <FormField
        label="Scopes"
        value={scopes}
        onChange={(event) => setScopes(event.target.value)}
        hint="Must include email."
      />
      {!editing && (
        <FormField
          label="Alias"
          value={alias}
          onChange={(event) => setCustomAlias(event.target.value)}
          hint="Appears in the sign-in address. Can't be changed later."
          error={shown("alias")}
        />
      )}
      {editing && provider && <SecretBox label="Redirect URI" value={provider.redirectUri} />}
      <ToggleRow
        label="Create accounts for new people"
        description="Off: only people who already have an account here can sign in this way. They are matched by a verified email."
        checked={allowSignUp}
        onChange={setAllowSignUp}
      />
      <ToggleRow label="Enabled" description="Show the sign-in button." checked={enabled} onChange={setEnabled} />
      {general && (
        <p className="form-error" role="alert">
          {general}
        </p>
      )}
      <FormActions
        busy={busy}
        submitLabel={busy ? "Saving…" : editing ? "Save changes" : "Add provider"}
        submitIcon={editing ? <Check size={15} /> : <Plus size={15} />}
        onCancel={onCancel}
      />
    </form>
  );
}
