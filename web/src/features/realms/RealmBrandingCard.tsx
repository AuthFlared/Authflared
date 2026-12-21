import { useId, useState, type ChangeEvent } from "react";
import { ImageUp, Palette } from "lucide-react";
import { Button, FormField, SettingsCard, TextButton } from "@/components/ui";
import { BrandingDesigner } from "@/features/branding/BrandingDesigner";
import { designErrors, toSaved, type Design, type RealmBranding } from "@/features/branding/design";
import { LoginPreview } from "@/features/branding/LoginPreview";
import { RealmAvatar } from "./RealmAvatar";
import type { Realm } from "./realm";
import type { ApiResult } from "@/api/result";

const MAX_LOGO_BYTES = 512 * 1024;
const LOGO_TYPES = ["image/png", "image/jpeg", "image/svg+xml", "image/webp"];
const FALLBACK_COLOR = "#171717";

export type Branding = {
  displayName: string;
  logoUrl: string | null;
  accentColor: string | null;
  branding: RealmBranding | null;
};

export function RealmBrandingCard({
  realm,
  onSave,
}: {
  realm: Realm;
  onSave: (branding: Branding) => Promise<ApiResult<Realm>>;
}) {
  // Drafts reset when the realm changes: the parent renders this card with key={realm.id}.
  const [name, setName] = useState(realm.label);
  const [color, setColor] = useState<string | null>(realm.color ?? null);
  const [logoUrl, setLogoUrl] = useState<string | null>(realm.logoUrl ?? null);
  const [design, setDesign] = useState<Design>(realm.data.branding ?? {});
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const fileId = useId();
  const colorId = useId();
  const draft: Realm = {
    ...realm,
    label: name.trim() || realm.label,
    logoUrl: logoUrl ?? undefined,
    color: color ?? undefined,
  };

  const onFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!LOGO_TYPES.includes(file.type)) {
      setError("Use a PNG, JPEG, SVG, or WebP image.");
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setError("Logos must be 512 KB or smaller.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setLogoUrl(String(reader.result));
      setError("");
      setDirty(true);
    };
    reader.readAsDataURL(file);
  };

  const save = async () => {
    if (Object.keys(designErrors(design)).length > 0) {
      setError("Fix the sign-in page design first: " + Object.values(designErrors(design))[0]);
      return;
    }
    setSaving(true);
    const result = await onSave({ displayName: draft.label, logoUrl, accentColor: color, branding: toSaved(design) });
    setSaving(false);
    if (result.ok) {
      setDirty(false);
      setError("");
    } else
      setError(
        result.fields.displayName ??
          result.fields.logoUrl ??
          result.fields.accentColor ??
          Object.entries(result.fields).find(([key]) => key.startsWith("branding"))?.[1] ??
          result.message,
      );
  };

  return (
    <SettingsCard
      id="branding"
      title="Realm branding"
      description="How this realm looks: its logo and color, and the design of its sign-in pages."
      icon={<Palette size={19} />}
    >
      <div className="branding-preview">
        <RealmAvatar realm={draft} />
        <div>
          <strong>{draft.label}</strong>
          <small>{draft.id}</small>
        </div>
      </div>
      <div className="setting-row">
        <div>
          <strong>Logo</strong>
          <p>PNG, JPEG, SVG, or WebP, up to 512 KB. Shown square.</p>
        </div>
        <div className="branding-actions">
          <label className="button button-secondary file-button" htmlFor={fileId}>
            <ImageUp size={16} aria-hidden="true" /> Upload logo
          </label>
          <input id={fileId} className="sr-only" type="file" accept={LOGO_TYPES.join(",")} onChange={onFile} />
          {logoUrl && (
            <Button
              variant="secondary"
              onClick={() => {
                setLogoUrl(null);
                setDirty(true);
              }}
            >
              Remove
            </Button>
          )}
        </div>
      </div>
      {error && (
        <p className="form-error setting-error" role="alert">
          {error}
        </p>
      )}
      <div className="setting-field">
        <FormField
          label="Display name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setDirty(true);
          }}
          hint="Shown in the realm switcher."
        />
      </div>
      <div className="setting-field">
        <div className="form-field">
          <label htmlFor={colorId}>Accent color</label>
          <div className="color-field">
            <input
              id={colorId}
              type="color"
              value={color ?? FALLBACK_COLOR}
              onChange={(event) => {
                setColor(event.target.value);
                setDirty(true);
              }}
            />
            <code>{color ?? "Default"}</code>
            {color && (
              <TextButton
                onClick={() => {
                  setColor(null);
                  setDirty(true);
                }}
              >
                Reset
              </TextButton>
            )}
          </div>
          <small>Used as the background when no logo is set.</small>
        </div>
      </div>
      <div className="setting-field">
        <p className="form-section">Sign-in page</p>
        <div className="branding-designer">
          <BrandingDesigner
            value={design}
            realm={realm.data.name}
            showAccent={false}
            onChange={(next) => {
              setDesign(next);
              setDirty(true);
            }}
          />
          <div className="branding-designer-preview">
            <LoginPreview design={design} name={draft.label} logoUrl={logoUrl} accentColor={color} />
            <small>
              Every sign-in, invitation and password page in this realm uses this design. An application can override it
              from the Clients page.
            </small>
          </div>
        </div>
      </div>
      <div className="settings-save setting-footer">
        <span role="status" aria-live="polite">
          {dirty ? "You have unsaved branding changes." : "Branding is up to date."}
        </span>
        <Button disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Save branding"}
        </Button>
      </div>
    </SettingsCard>
  );
}
