import {
  useId,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { Check, ChevronDown, Copy, Plus, Search, X } from "lucide-react";

type ButtonVariant = "primary" | "secondary" | "danger";

/** A small spinning ring for work in progress. Decorative: put the words ("Loading…") next to it, or in an aria-live region. */
export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

/** `loading` marks work in progress: the button is disabled, announced as busy, and shows a spinner in place of its icon. */
export function Button({
  variant = "primary",
  icon,
  loading,
  disabled,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; icon?: ReactNode; loading?: boolean }) {
  return (
    <button
      className={["button", `button-${variant}`, className].filter(Boolean).join(" ")}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? <Spinner /> : icon}
      {children}
    </button>
  );
}

export function TextButton({
  loading,
  disabled,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { loading?: boolean }) {
  return (
    <button
      className={["text-button", className].filter(Boolean).join(" ")}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  danger,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; danger?: boolean }) {
  return (
    <button
      className={["icon-button", danger && "icon-button-danger", className].filter(Boolean).join(" ")}
      aria-label={label}
      title={label}
      {...props}
    >
      {children}
    </button>
  );
}

export function RowActions({ children }: { children: ReactNode }) {
  return <div className="row-actions">{children}</div>;
}

export type Tone = "success" | "warn" | "error" | "muted";

export function StatusPill({ tone = "success", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={tone === "success" ? "state-pill" : `state-pill state-${tone}`}>
      <i />
      {children}
    </span>
  );
}

export function Switch({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      className={`switch${checked ? " switch-on" : ""}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}

export function SearchField({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className="table-search">
      <Search size={16} aria-hidden="true" />
      <span className="sr-only">{label}</span>
      <input {...props} />
    </label>
  );
}

export function SelectField({
  label,
  visibleLabel,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string; visibleLabel?: boolean }) {
  const id = useId();
  if (visibleLabel) {
    return (
      <div className="form-field">
        <label htmlFor={id}>{label}</label>
        <div className="select-wrap select-wrap-block">
          <select id={id} {...props}>
            {children}
          </select>
          <ChevronDown size={15} aria-hidden="true" />
        </div>
      </div>
    );
  }
  return (
    <label className="select-wrap">
      <span className="sr-only">{label}</span>
      <select {...props}>{children}</select>
      <ChevronDown size={15} aria-hidden="true" />
    </label>
  );
}

export function FormField({
  label,
  hint,
  secret,
  error,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; secret?: boolean; error?: string }) {
  const id = useId();
  return (
    <div className="form-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type={secret ? "password" : "text"}
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        {...props}
      />
      {hint && !error && <small>{hint}</small>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function PageHeading({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <header className="page-heading">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </header>
  );
}

export function PageStats({ label, items }: { label: string; items: { label: string; value: ReactNode }[] }) {
  return (
    <section className="page-stats" aria-label={label}>
      {items.map((item) => (
        <div key={item.label}>
          <span>{item.label}</span>
          <strong>{item.value}</strong>
        </div>
      ))}
    </section>
  );
}

export function DataPanel({
  title,
  description,
  action,
  tools,
  footer,
  children,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  tools?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section className="panel data-panel" aria-labelledby={titleId}>
      <div className={`panel-heading${tools ? " list-heading" : ""}`}>
        <div>
          <h2 id={titleId}>{title}</h2>
          <p>{description}</p>
        </div>
        {tools && <div className="list-tools">{tools}</div>}
        {action}
      </div>
      {children}
      {footer && <div className="panel-foot">{footer}</div>}
    </section>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="empty-state">{children}</p>;
}

/** A list that is still loading: a spinner and what is being loaded, announced to screen readers. */
export function LoadingState({ children }: { children: ReactNode }) {
  return (
    <p className="empty-state" role="status">
      <span className="loading-line">
        <Spinner />
        {children}
      </span>
    </p>
  );
}

export function SettingsCard({
  id,
  title,
  description,
  icon,
  action,
  children,
}: {
  id: string;
  title: string;
  description: string;
  icon: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section className="panel settings-card" id={id} aria-labelledby={titleId}>
      <div className="settings-card-heading">
        <div>
          <h2 id={titleId}>{title}</h2>
          <p>{description}</p>
        </div>
        {action ?? (
          <span className="settings-card-icon" aria-hidden="true">
            {icon}
          </span>
        )}
      </div>
      {children}
    </section>
  );
}

export function SettingRow({
  id,
  title,
  description,
  control,
}: {
  id?: string;
  title: string;
  description: ReactNode;
  control: ReactNode;
}) {
  return (
    <div className="setting-row" id={id}>
      <div>
        <strong>{title}</strong>
        <p>{description}</p>
      </div>
      {control}
    </div>
  );
}

export function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="realm-detail">
      <span>{label}</span>
      <code>{value}</code>
    </div>
  );
}

export function TextAreaField({
  label,
  hint,
  error,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; hint?: string; error?: string }) {
  const id = useId();
  return (
    <div className="form-field">
      <label htmlFor={id}>{label}</label>
      <textarea id={id} rows={3} aria-invalid={error ? true : undefined} {...props} />
      {hint && !error && <small>{hint}</small>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function CheckboxGroup({
  label,
  hint,
  options,
  value,
  onChange,
  error,
}: {
  label: string;
  hint?: string;
  options: { value: string; label: string; description?: string }[];
  value: string[];
  onChange: (value: string[]) => void;
  error?: string;
}) {
  const toggle = (item: string) =>
    onChange(value.includes(item) ? value.filter((entry) => entry !== item) : [...value, item]);
  return (
    <fieldset className="check-group">
      <legend>{label}</legend>
      {hint && !error && <small className="check-hint">{hint}</small>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="check-grid">
        {options.map((option) => (
          <label className={`check-option${value.includes(option.value) ? " is-checked" : ""}`} key={option.value}>
            <input type="checkbox" checked={value.includes(option.value)} onChange={() => toggle(option.value)} />
            <span>
              <strong>{option.label}</strong>
              {option.description && <small>{option.description}</small>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="toggle-row">
      <div>
        <strong>{label}</strong>
        <p>{description}</p>
      </div>
      <Switch label={label} checked={checked} onChange={onChange} />
    </div>
  );
}

// A read-only value (client secret, signing secret, redirect URI) with a copy button.
export function SecretBox({
  label,
  value,
  note,
  warn,
}: {
  label: string;
  value: string;
  note?: string;
  warn?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(value).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };
  return (
    <div className="secret-box">
      <span className="secret-label">{label}</span>
      <code>{value}</code>
      {note && <small className={warn ? "secret-warn" : undefined}>{note}</small>}
      <div>
        <Button
          variant="secondary"
          icon={copied ? <Check size={15} /> : <Copy size={15} />}
          onClick={copy}
          aria-label={`Copy ${label.toLowerCase()}`}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

// Add-one-at-a-time list (redirect URIs, domains, IP ranges). Enter or Add commits; pasted lists are split on commas and newlines.
export function ListInput({
  label,
  hint,
  placeholder,
  values,
  onChange,
  validate,
  error,
}: {
  label: string;
  hint?: string;
  placeholder?: string;
  values: string[];
  onChange: (values: string[]) => void;
  validate?: (value: string) => string;
  error?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState("");

  const commit = () => {
    const items = draft
      .split(/[\n,]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (items.length === 0) {
      setDraftError("");
      return;
    }
    for (const item of items) {
      const problem = validate?.(item);
      if (problem) {
        setDraftError(problem);
        return;
      }
    }
    onChange([...values, ...items.filter((item, index) => !values.includes(item) && items.indexOf(item) === index)]);
    setDraft("");
    setDraftError("");
  };
  const message = draftError || error;

  return (
    <div className="form-field list-input">
      <label htmlFor={id}>{label}</label>
      <div className="list-input-row">
        <input
          id={id}
          value={draft}
          placeholder={placeholder}
          autoComplete="off"
          aria-invalid={message ? true : undefined}
          onChange={(event) => {
            setDraft(event.target.value);
            if (draftError) setDraftError("");
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            }
          }}
          onBlur={() => {
            if (draft.trim()) commit();
          }}
        />
        <Button type="button" variant="secondary" icon={<Plus size={15} />} onClick={commit}>
          Add
        </Button>
      </div>
      {message ? (
        <p className="form-error" role="alert">
          {message}
        </p>
      ) : (
        hint && <small>{hint}</small>
      )}
      {values.length > 0 && (
        <ul className="list-items" aria-label={label}>
          {values.map((value) => (
            <li key={value}>
              <code>{value}</code>
              <IconButton
                type="button"
                label={`Remove ${value}`}
                onClick={() => onChange(values.filter((item) => item !== value))}
              >
                <X size={14} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
