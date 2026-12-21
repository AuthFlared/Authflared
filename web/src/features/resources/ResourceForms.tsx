import { useState, type FormEvent, type ReactNode } from "react";
import { Check, Plus } from "lucide-react";
import { FormActions } from "@/components/Dialog";
import {
  Button,
  CheckboxGroup,
  FormField,
  ListInput,
  SecretBox,
  SelectField,
  TextAreaField,
  TextButton,
  ToggleRow,
} from "@/components/ui";
import {
  API_SCOPES,
  WEBHOOK_EVENTS,
  isHttpsUrl,
  randomToken,
  type ApiKey,
  type FormContext,
  type Webhook,
} from "./resourceTypes";

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

function Success({ message, onDone, children }: { message: string; onDone: () => void; children?: ReactNode }) {
  return (
    <div className="dialog-form">
      <p className="form-success" role="status">
        <Check size={16} aria-hidden="true" /> {message}
      </p>
      {children}
      <div className="dialog-actions">
        <Button onClick={onDone}>Done</Button>
      </div>
    </div>
  );
}

/* ---------- Webhook endpoint ---------- */
export function WebhookForm({ onCreate, onDone, onCancel }: FormContext<Webhook>) {
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [events, setEvents] = useState<string[]>([]);
  const [submitted, setSubmitted] = useState(false);
  const [created, setCreated] = useState<{ secret: string } | null>(null);

  const errors = {
    url: !isHttpsUrl(url.trim()) ? "Enter an https:// URL (http:// is allowed for localhost)." : "",
    events: events.length === 0 ? "Choose at least one event." : "",
  };
  const shown = (key: keyof typeof errors) => (submitted ? errors[key] : "");

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.values(errors).some(Boolean)) return;
    onCreate({
      id: `${url.trim()}-${Date.now()}`,
      url: url.trim(),
      description: description.trim(),
      events,
      lastDelivery: "Never",
      status: "Healthy",
    });
    setCreated({ secret: `whsec_${randomToken(32)}` });
  };

  if (created) {
    return (
      <Success message="Endpoint added." onDone={onDone}>
        <SecretBox
          label="Signing secret"
          value={created.secret}
          note="Use it to verify the X-Authflared-Signature header on each delivery. It won't be shown again."
          warn
        />
      </Success>
    );
  }

  return (
    <form className="dialog-form" onSubmit={submit} noValidate>
      <p>Authflared sends a signed JSON POST to this URL whenever a selected event happens in this realm.</p>
      <p className="form-section">Destination</p>
      <FormField
        label="Endpoint URL"
        autoFocus
        value={url}
        onChange={(event) => setUrl(event.target.value)}
        placeholder="https://api.example.com/hooks/auth"
        error={shown("url")}
      />
      <FormField
        label="Description"
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        hint="Optional. For example, which service receives this."
      />
      <p className="form-section">Events</p>
      <div className="check-actions">
        <TextButton type="button" onClick={() => setEvents(WEBHOOK_EVENTS.map((item) => item.value))}>
          Select all
        </TextButton>
        <TextButton type="button" onClick={() => setEvents([])}>
          Clear
        </TextButton>
      </div>
      <CheckboxGroup
        label="Events"
        options={WEBHOOK_EVENTS}
        value={events}
        onChange={setEvents}
        error={shown("events")}
      />
      <FormActions submitLabel="Add endpoint" submitIcon={<Plus size={15} />} onCancel={onCancel} />
    </form>
  );
}

/* ---------- API key ---------- */
const EXPIRY: Record<string, string> = {
  "30 days": "In 30 days",
  "90 days": "In 90 days",
  "1 year": "In 1 year",
  "No expiry": "Never",
};
const CIDR = /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/;

export function ApiKeyForm({ existing, onCreate, onDone, onCancel }: FormContext<ApiKey>) {
  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState("90 days");
  const [scopes, setScopes] = useState<string[]>([]);
  const [allowlist, setAllowlist] = useState<string[]>([]);
  const [submitted, setSubmitted] = useState(false);
  const [created, setCreated] = useState<{ key: string } | null>(null);

  const errors = {
    name: !name.trim()
      ? "Enter a key name."
      : existing.some((key) => key.name.toLowerCase() === name.trim().toLowerCase())
        ? "A key with this name already exists."
        : "",
    scopes: scopes.length === 0 ? "Choose at least one scope." : "",
  };
  const shown = (key: keyof typeof errors) => (submitted ? errors[key] : "");

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.values(errors).some(Boolean)) return;
    const key = `af_live_${randomToken(40)}`;
    onCreate({
      id: `${name.trim()}-${Date.now()}`,
      name: name.trim(),
      prefix: `${key.slice(0, 12)}…`,
      created: "Today",
      lastUsed: "Never",
      expires: EXPIRY[expiry],
      scopes,
      status: "Active",
    });
    setCreated({ key });
  };

  if (created) {
    return (
      <Success message={`${name.trim()} is ready.`} onDone={onDone}>
        <SecretBox label="API key" value={created.key} note="Copy it now. For security it won't be shown again." warn />
      </Success>
    );
  }

  return (
    <form className="dialog-form" onSubmit={submit} noValidate>
      <p>Create a key for a script or service that manages this realm. Give it only the access it needs.</p>
      <p className="form-section">Details</p>
      <FormField
        label="Key name"
        autoFocus
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder="e.g. Terraform"
        error={shown("name")}
      />
      <SelectField visibleLabel label="Expires" value={expiry} onChange={(event) => setExpiry(event.target.value)}>
        {Object.keys(EXPIRY).map((label) => (
          <option key={label}>{label}</option>
        ))}
      </SelectField>
      {expiry === "No expiry" && (
        <p className="form-hint">Keys that never expire stay valid until you revoke them. Prefer an expiry date.</p>
      )}
      <p className="form-section">Access</p>
      <CheckboxGroup label="Scopes" options={API_SCOPES} value={scopes} onChange={setScopes} error={shown("scopes")} />
      <ListInput
        label="IP allowlist"
        placeholder="203.0.113.0/24"
        values={allowlist}
        onChange={setAllowlist}
        validate={(value) => (CIDR.test(value) ? "" : "Enter an IPv4 address or range like 203.0.113.0/24.")}
        hint="Optional. Only these addresses can use the key. Leave empty to allow any."
      />
      <FormActions submitLabel="Create key" submitIcon={<Plus size={15} />} onCancel={onCancel} />
    </form>
  );
}
