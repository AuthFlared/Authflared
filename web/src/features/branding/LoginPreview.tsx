import type { CSSProperties } from "react";
import type { Design } from "./design";

const readable = (hex: string) => {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.4 ? "#111111" : "#ffffff";
};

/**
 * A small picture of the hosted sign-in page for the design being edited. It is drawn here rather than loaded from the Worker
 * so it updates as you type, before anything is saved. The real page is what people see; this follows its layout rules:
 * a split puts the photo beside the form, and "match device" shows light.
 */
export function LoginPreview({
  design,
  name,
  logoUrl,
  accentColor,
}: {
  design: Design;
  name: string;
  logoUrl?: string | null;
  accentColor?: string | null;
}) {
  const layout = design.layout ?? "centered";
  const mode = design.mode === "dark" ? "dark" : "light";
  const accent = design.accentColor || accentColor || "#171717";
  const split = layout !== "centered";
  const image = design.heroImageUrl?.trim();
  const hero = (
    <div className="pv-hero" style={image ? undefined : { background: accent, color: readable(accent) }}>
      {image && <img src={image} alt="" />}
      {image && <div className="pv-scrim" />}
      <div className="pv-hero-text">
        <strong>{design.heroHeadline?.trim() || "Your headline"}</strong>
        <span>{design.heroTagline?.trim() || "A line about your product"}</span>
      </div>
    </div>
  );
  const form = (
    <div className="pv-panel">
      <div className="pv-card">
        {logoUrl ? (
          <img className="pv-logo" src={logoUrl} alt="" />
        ) : (
          <span className="pv-mark" style={{ background: accent }} />
        )}
        <b className="pv-name">{name}</b>
        <b>Sign in</b>
        <span className="pv-input" />
        <span className="pv-input" />
        <span className="pv-button" style={{ background: accent, color: readable(accent) }}>
          Sign in
        </span>
      </div>
    </div>
  );
  return (
    <div
      className={`login-preview pv-${mode}${split ? " pv-split" : ""}`}
      role="img"
      aria-label={`Preview of the sign-in page: ${layout === "centered" ? "centered card" : layout === "split-left" ? "image on the left" : "image on the right"}, ${mode} mode`}
      style={{ "--pv-accent": accent } as CSSProperties}
    >
      {split && layout === "split-left" && hero}
      {form}
      {split && layout === "split-right" && hero}
    </div>
  );
}
