import { useId, useRef, type ChangeEvent } from "react";
import { ImageUp } from "lucide-react";
import { FormField, TextButton } from "@/components/ui";
import { PHOTO_TYPES, useImageUpload } from "./useImageUpload";
import { designErrors, LAYOUT_OPTIONS, MAX_HEADLINE, MAX_TAGLINE, MODE_OPTIONS, type Design } from "./design";

const FALLBACK = "#171717";

/**
 * The controls for a sign-in page design: layout, mode, accent color and the split's photo and words. `inherited` is what an
 * empty field falls back to (the realm's design, when editing a client); it is shown as the placeholder and a "using …" hint.
 */
export function BrandingDesigner({
  value,
  onChange,
  inherited,
  showAccent = true,
  accentFallback,
  realm,
}: {
  /** The realm uploaded photos go to. Without it only a link can be given. */
  realm?: string;
  value: Design;
  onChange: (next: Design) => void;
  inherited?: Design;
  showAccent?: boolean;
  accentFallback?: string | null;
}) {
  const colorId = useId();
  const errors = designErrors(value);
  const set = (patch: Partial<Design>) => onChange({ ...value, ...patch });
  const layout = value.layout ?? inherited?.layout ?? "centered";
  const split = layout !== "centered";
  const fileId = useId();
  const photo = useImageUpload(realm);
  // An upload finishes later: it must be applied to the design as it is then, not as it was when the file was picked.
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };

  const onPhoto = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const url = await photo.upload(file);
    if (url) latest.current.onChange({ ...latest.current.value, heroImageUrl: url });
  };

  return (
    <div className="designer">
      <fieldset className="designer-group">
        <legend>Layout</legend>
        <div className="layout-tiles" role="radiogroup" aria-label="Layout">
          {LAYOUT_OPTIONS.map((option) => {
            const selected = layout === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`layout-tile${selected ? " layout-tile-on" : ""}`}
                onClick={() => set({ layout: option.value })}
              >
                <span className={`tile-art tile-${option.value}`} aria-hidden="true">
                  <i />
                  <i />
                </span>
                <strong>{option.label}</strong>
                <small>{option.description}</small>
              </button>
            );
          })}
        </div>
        {inherited && !value.layout && <small className="designer-hint">Using the realm's layout.</small>}
        {inherited && value.layout && (
          <TextButton onClick={() => set({ layout: undefined })}>Use the realm's layout</TextButton>
        )}
      </fieldset>

      <fieldset className="designer-group">
        <legend>Appearance</legend>
        <div className="segmented" role="radiogroup" aria-label="Appearance">
          {MODE_OPTIONS.map((option) => {
            const selected = (value.mode ?? inherited?.mode ?? "auto") === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                className={selected ? "segment segment-on" : "segment"}
                onClick={() => set({ mode: option.value })}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </fieldset>

      {showAccent && (
        <div className="form-field">
          <label htmlFor={colorId}>Accent color</label>
          <div className="color-field">
            <input
              id={colorId}
              type="color"
              value={value.accentColor || inherited?.accentColor || accentFallback || FALLBACK}
              onChange={(event) => set({ accentColor: event.target.value })}
            />
            <code>{value.accentColor || inherited?.accentColor || accentFallback || "Default"}</code>
            {value.accentColor && <TextButton onClick={() => set({ accentColor: undefined })}>Reset</TextButton>}
          </div>
          <small>The button color{split ? ", and the panel color when there is no photo" : ""}.</small>
        </div>
      )}

      {split ? (
        <>
          <FormField
            label="Photo URL"
            inputMode="url"
            value={value.heroImageUrl ?? ""}
            onChange={(event) => set({ heroImageUrl: event.target.value })}
            placeholder={inherited?.heroImageUrl || "https://images.example.com/office.jpg"}
            hint="Upload a photo or paste an https:// link. It fills the panel, under a dark shade so the words stay readable."
            error={errors.heroImageUrl ?? ""}
          />
          {realm && (
            <div className="photo-upload">
              <label className="button button-secondary file-button" htmlFor={fileId}>
                <ImageUp size={16} aria-hidden="true" /> {photo.uploading ? "Uploading…" : "Upload photo"}
              </label>
              <input
                id={fileId}
                className="sr-only"
                type="file"
                accept={PHOTO_TYPES.join(",")}
                disabled={photo.uploading}
                onChange={(event) => void onPhoto(event)}
              />
              {value.heroImageUrl && (
                <TextButton onClick={() => set({ heroImageUrl: undefined })}>Remove photo</TextButton>
              )}
              <small className="designer-hint">PNG, JPEG or WebP, up to 5 MB.</small>
              {photo.error && (
                <p className="form-error" role="alert">
                  {photo.error}
                </p>
              )}
            </div>
          )}
          <FormField
            label="Headline"
            value={value.heroHeadline ?? ""}
            onChange={(event) => set({ heroHeadline: event.target.value })}
            placeholder={inherited?.heroHeadline || "Welcome back"}
            maxLength={MAX_HEADLINE + 20}
            error={errors.heroHeadline ?? ""}
          />
          <FormField
            label="Tagline"
            value={value.heroTagline ?? ""}
            onChange={(event) => set({ heroTagline: event.target.value })}
            placeholder={inherited?.heroTagline || "Your work, in one place"}
            maxLength={MAX_TAGLINE + 20}
            error={errors.heroTagline ?? ""}
          />
          <small className="designer-hint">The panel is hidden on phones, so the form is always first.</small>
        </>
      ) : (
        <small className="designer-hint">Choose an image layout to add a photo and a headline.</small>
      )}
    </div>
  );
}
