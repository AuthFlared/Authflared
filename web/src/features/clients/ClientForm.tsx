import { useState, type FormEvent } from "react";
import { Check, Plus } from "lucide-react";
import { FormActions } from "@/components/Dialog";
import { CheckboxGroup, FormField, ListInput, SecretBox, SelectField, ToggleRow, Button } from "@/components/ui";
import { BrandingDesigner } from "@/features/branding/BrandingDesigner";
import { designErrors, merged, toSaved, type ClientBranding, type Design } from "@/features/branding/design";
import { LoginPreview } from "@/features/branding/LoginPreview";
import { realmAuthorizeUrl, slugify, useRealm } from "@/features/realms/realm";
import { isHttpsUrl } from "@/lib/url";
import type { ApiResult } from "@/api/result";
import type { Client, ClientWithSecret, CreateClientInput, UpdateClientInput } from "./useClients";

type Grant = Client["grantTypes"][number];

export const CLIENT_ID = /^[a-z0-9][a-z0-9-]{1,98}[a-z0-9]$/;
export const CLIENT_ID_RULE =
  "Use 3 to 100 lowercase letters, numbers, or hyphens, not starting or ending with a hyphen.";
const PROTOCOLS: { value: Client["protocol"]; label: string }[] = [
  { value: "oidc", label: "OpenID Connect" },
  { value: "oauth2", label: "OAuth 2.0" },
];
const TYPES: { value: Client["type"]; label: string }[] = [
  { value: "confidential", label: "Confidential" },
  { value: "public", label: "Public" },
];
const GRANTS: { value: Grant; label: string; description: string }[] = [
  { value: "authorization_code", label: "Authorization code", description: "Users sign in through the browser." },
  { value: "refresh_token", label: "Refresh token", description: "Stay signed in without asking again." },
  {
    value: "client_credentials",
    label: "Client credentials",
    description: "A service signs in as itself, with no user.",
  },
];

/**
 * A native-app redirect (RFC 8252): a reverse-domain scheme with a path, e.g. `com.example.app:/oauth/callback`.
 * The same check as `isPrivateSchemeRedirectUri` in worker/src/domain/client-rules.ts, which stays the authority.
 */
const APP_SCHEME =
  /^(?!(?:javascript|vbscript|data|file|blob|about|https?)\.)[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/;
export function isAppRedirectUri(value: string) {
  if (value.includes("*") || value.includes("#") || value.includes("\\")) return false;
  const match = value.match(/^([a-z0-9.+-]+):(\/(?!\/)[A-Za-z0-9._~\-/%]*)(\?[^#]*)?$/);
  if (!match || !APP_SCHEME.test(match[1]) || match[2] === "/") return false;
  try {
    const url = new URL(value);
    return url.protocol === `${match[1]}:` && url.host === "" && url.pathname === match[2];
  } catch {
    return false;
  }
}

const redirectProblem = (value: string) => {
  if (value.includes("*")) return "Wildcards are not allowed. List each address.";
  if (value.includes("#")) return "Redirect URIs cannot contain a #fragment.";
  return isHttpsUrl(value) || isAppRedirectUri(value)
    ? ""
    : "Use https://, http:// for localhost, or an app link like com.example.app:/callback.";
};

/** The rules that involve more than one field. The API enforces the same ones; checking here just saves a round trip. */
function ruleErrors(type: Client["type"], grants: Grant[], redirectUris: string[], requirePkce: boolean) {
  const errors: { grantTypes?: string; redirectUris?: string; requirePkce?: string } = {};
  if (grants.length === 0) errors.grantTypes = "Choose at least one grant type.";
  else if (grants.includes("refresh_token") && !grants.includes("authorization_code"))
    errors.grantTypes = "The refresh token grant needs the authorization code grant.";
  else if (type === "public" && grants.includes("client_credentials"))
    errors.grantTypes = "Public clients cannot use the client credentials grant.";
  else if (!grants.includes("authorization_code"))
    errors.grantTypes = "An application needs the authorization code grant. For a machine, create a service account.";
  if (grants.includes("authorization_code") && redirectUris.length === 0)
    errors.redirectUris = "Add at least one redirect URI to use the authorization code grant.";
  if (type === "public" && !requirePkce) errors.requirePkce = "Public clients must require PKCE.";
  if (type !== "public" && redirectUris.some(isAppRedirectUri))
    errors.redirectUris =
      "An app link (reverse-domain scheme) can only be used by a public client (a mobile app that uses PKCE).";
  return errors;
}

export type ClientFormResult = ApiResult<ClientWithSecret>;

/** Registers a client, or edits one when `client` is given. The client ID, protocol, and type are fixed once created. */
export function ClientForm({
  client,
  onCreate,
  onUpdate,
  onDone,
  onCancel,
}: {
  client?: Client;
  onCreate?: (input: CreateClientInput) => Promise<ClientFormResult>;
  onUpdate?: (patch: UpdateClientInput) => Promise<ApiResult<Client>>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const realm = useRealm();
  const editing = Boolean(client);
  const [name, setName] = useState(client?.name ?? "");
  const [customId, setCustomId] = useState<string | null>(null);
  const [description, setDescription] = useState(client?.description ?? "");
  const [protocol, setProtocol] = useState<Client["protocol"]>(client?.protocol ?? "oidc");
  const [type, setType] = useState<Client["type"]>(client?.type ?? "confidential");
  const [grants, setGrants] = useState<Grant[]>(client?.grantTypes ?? ["authorization_code", "refresh_token"]);
  const [requirePkce, setRequirePkce] = useState(client?.requirePkce ?? true);
  const [redirectUris, setRedirectUris] = useState<string[]>(client?.redirectUris ?? []);
  const initialDesign: Design = client?.branding ?? {};
  const [design, setDesign] = useState<Design>(initialDesign);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const [created, setCreated] = useState<ClientWithSecret | null>(null);

  const realmDesign: Design = realm.data.branding ?? {};
  const clientId = client?.clientId ?? customId ?? slugify(name).slice(0, 100).replace(/-$/, "");
  const rules = ruleErrors(type, grants, redirectUris, requirePkce);
  const errors = {
    name: name.trim() ? "" : "Enter a client name.",
    clientId: !clientId ? "Enter a client ID." : CLIENT_ID.test(clientId) ? "" : CLIENT_ID_RULE,
    grantTypes: rules.grantTypes ?? "",
    redirectUris: rules.redirectUris ?? "",
    requirePkce: rules.requirePkce ?? "",
    design: Object.values(designErrors(design))[0] ?? "",
  };
  const shown = (key: keyof typeof errors) => (submitted ? errors[key] : "") || server?.fields[key] || "";
  const idTaken = server && /already exists/.test(server.message) ? server.message : "";
  const general = server && !Object.keys(server.fields).length && !idTaken ? server.message : "";

  const changeType = (next: Client["type"]) => {
    setType(next);
    if (next === "public") {
      // Public clients cannot hold a secret, so drop the grant that needs one and force PKCE.
      setGrants((current) => current.filter((grant) => grant !== "client_credentials"));
      setRequirePkce(true);
    }
    setServer(null);
  };
  const grantOptions = GRANTS.filter((grant) => type === "confidential" || grant.value !== "client_credentials");

  const designChanged = JSON.stringify(toSaved(design)) !== JSON.stringify(toSaved(initialDesign));
  /** The client's own design. The logo is not edited here, so one set through the API is kept. */
  const savedBranding = (): ClientBranding | null => {
    const saved = toSaved(design);
    const kept = client?.branding?.logoUrl;
    return saved || kept ? { ...(saved ?? {}), ...(kept ? { logoUrl: kept } : {}) } : null;
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.values(errors).some(Boolean) || busy) return;
    setBusy(true);
    setServer(null);
    const result: ClientFormResult | ApiResult<Client> = editing
      ? await onUpdate!({
          name: name.trim(),
          description: description.trim() || null,
          redirectUris,
          grantTypes: grants,
          requirePkce,
          ...(designChanged ? { branding: savedBranding() } : {}),
        })
      : await onCreate!({
          clientId,
          name: name.trim(),
          description: description.trim() || undefined,
          protocol,
          type,
          redirectUris,
          grantTypes: grants,
          requirePkce,
          ...(savedBranding() ? { branding: savedBranding()! } : {}),
        });
    setBusy(false);
    if (!result.ok) {
      setServer({ message: result.message, fields: result.fields });
      return;
    }
    if (editing) onDone();
    else setCreated(result.value as ClientWithSecret);
  };

  if (created) {
    return (
      <div className="dialog-form">
        <p className="form-success" role="status">
          <Check size={16} aria-hidden="true" /> {created.client.name} is registered.
        </p>
        <SecretBox label="Client ID" value={created.client.clientId} />
        <SecretBox
          label="Authorization endpoint"
          value={realmAuthorizeUrl(realm)}
          note="Send people here to sign in. See the API docs for the parameters."
        />
        {created.secret ? (
          <SecretBox label="Client secret" value={created.secret} note="Copy it now. It won't be shown again." warn />
        ) : (
          <p className="form-hint">Public clients have no secret. They use PKCE instead.</p>
        )}
        <div className="dialog-actions">
          <Button onClick={onDone}>Done</Button>
        </div>
      </div>
    );
  }

  return (
    <form className="dialog-form" onSubmit={submit} noValidate>
      <p>
        {editing
          ? "Update how this application signs users in. The client ID, protocol, and type cannot be changed."
          : "Register an application that will sign users in to this realm."}
      </p>
      <p className="form-section">Application</p>
      <FormField
        label="Client name"
        autoFocus
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          setServer(null);
        }}
        placeholder="e.g. customer-portal"
        error={shown("name")}
      />
      <FormField
        label="Client ID"
        value={clientId}
        readOnly={editing}
        disabled={editing}
        onChange={(event) => {
          setCustomId(event.target.value);
          setServer(null);
        }}
        hint={editing ? "Fixed once created." : "Generated from the name. Used as client_id in your app."}
        error={shown("clientId") || idTaken}
      />
      <FormField
        label="Description"
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        hint="Optional. Shown to administrators."
      />
      <p className="form-section">Sign-in</p>
      <div className="form-row">
        <SelectField
          visibleLabel
          label="Protocol"
          value={protocol}
          disabled={editing}
          onChange={(event) => setProtocol(event.target.value as Client["protocol"])}
        >
          {PROTOCOLS.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </SelectField>
        <SelectField
          visibleLabel
          label="Client type"
          value={type}
          disabled={editing}
          onChange={(event) => changeType(event.target.value as Client["type"])}
        >
          {TYPES.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </SelectField>
      </div>
      <p className="form-hint">
        {type === "confidential"
          ? "Confidential clients keep a secret on a server."
          : "Public clients (SPAs, mobile apps) use PKCE and have no secret."}
      </p>
      <CheckboxGroup
        label="Grant types"
        options={grantOptions}
        value={grants}
        onChange={(next) => {
          setGrants(next as Grant[]);
          setServer(null);
        }}
        error={shown("grantTypes")}
      />
      <ToggleRow
        label="Require PKCE"
        description={
          type === "public"
            ? "Always on for public clients."
            : "Protects the authorization code from interception. Recommended for every client."
        }
        checked={requirePkce || type === "public"}
        onChange={(checked) => type === "confidential" && setRequirePkce(checked)}
      />
      {shown("requirePkce") && (
        <p className="form-error" role="alert">
          {shown("requirePkce")}
        </p>
      )}
      <ListInput
        label="Redirect URIs"
        placeholder="https://app.example.com/callback"
        values={redirectUris}
        onChange={(next) => {
          setRedirectUris(next);
          setServer(null);
        }}
        validate={redirectProblem}
        error={shown("redirectUris")}
        hint="Press Enter or Add. Users return only to these addresses after sign-in."
      />
      {grants.includes("authorization_code") && (
        <details className="design-section" open={Boolean(client?.branding && Object.keys(client.branding).length)}>
          <summary>Sign-in page design</summary>
          <p className="form-hint">
            Optional. Anything you leave empty uses {realm.label}'s design (set in Settings → Realm branding).
          </p>
          <div className="branding-designer">
            <BrandingDesigner
              value={design}
              realm={realm.data.name}
              onChange={(next) => {
                setDesign(next);
                setServer(null);
              }}
              inherited={realmDesign}
              accentFallback={realm.color ?? null}
            />
            <div className="branding-designer-preview">
              <LoginPreview
                design={merged(realmDesign, design)}
                name={client?.name ?? (name.trim() || "Your app")}
                logoUrl={client?.branding?.logoUrl ?? realm.logoUrl}
                accentColor={realm.color}
              />
              <small>What people see when they sign in to this application.</small>
            </div>
          </div>
        </details>
      )}
      {general && (
        <p className="form-error" role="alert">
          {general}
        </p>
      )}
      <FormActions
        busy={busy}
        submitLabel={busy ? "Saving…" : editing ? "Save changes" : "Register client"}
        submitIcon={editing ? <Check size={15} /> : <Plus size={15} />}
        onCancel={onCancel}
      />
    </form>
  );
}
