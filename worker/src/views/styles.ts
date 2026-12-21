// The one stylesheet shared by every hosted page (sign-in, errors, and whatever comes next: MFA, consent, password reset).
// System fonts only: the pages make no third-party requests, so they load fast and leak nothing to a font host.
// Colors come from custom properties. A realm's accent color overrides --accent and --on-accent (see theme.ts).

export const STYLES = `
:root {
  color-scheme: light dark;
  --bg: #f5f5f6; --card: #ffffff; --text: #171717; --muted: #5c5f66; --border: #e3e3e6; --input-border: #c9c9ce;
  --accent: #171717; --on-accent: #ffffff; --focus: #2563eb;
  --danger: #a13c3c; --danger-bg: #fbefef; --danger-border: #eccaca;
  --radius: 12px;
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  -webkit-text-size-adjust: 100%;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0e0e10; --card: #17171a; --text: #f3f3f4; --muted: #a3a6ad; --border: #2b2b30; --input-border: #4a4a52;
    --accent: #f3f3f4; --on-accent: #111111; --focus: #6ea0ff;
    --danger: #f2a6a6; --danger-bg: #2b1819; --danger-border: #5a2b2d;
  }
  .brand-logo { padding: 6px; background: #ffffff; }
}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; padding: 24px 16px; background: radial-gradient(900px 420px at 50% -120px, color-mix(in srgb, var(--accent) 9%, transparent), transparent 70%), var(--bg); color: var(--text); font-size: 15px; line-height: 1.5; }

.card { width: 100%; max-width: 420px; padding: 36px 32px; background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: 0 1px 2px rgb(0 0 0 / .04), 0 8px 24px rgb(0 0 0 / .06); }
.brand { display: flex; flex-direction: column; align-items: center; gap: 10px; margin-bottom: 28px; min-width: 0; text-align: center; }
.brand-logo { width: auto; height: 56px; max-width: 200px; flex: none; border-radius: 12px; object-fit: contain; }
.brand-mark { height: 34px; width: auto; flex: none; }
.brand-name { font-weight: 600; font-size: 15px; color: var(--muted); letter-spacing: .01em; overflow-wrap: anywhere; }

h1 { margin: 0 0 6px; font-size: 26px; line-height: 1.25; letter-spacing: -0.02em; text-align: center; }
.lede { margin: 0 0 28px; color: var(--muted); text-align: center; overflow-wrap: anywhere; }
.lede strong { color: var(--text); font-weight: 600; }

form { display: grid; gap: 18px; }
.field { display: grid; gap: 7px; }
label { font-size: 13px; font-weight: 600; }
input { width: 100%; min-height: 44px; padding: 10px 12px; border: 1px solid var(--input-border); border-radius: 8px; background: transparent; color: var(--text); font: inherit; }
input::placeholder { color: var(--muted); opacity: .8; }
input:hover { border-color: var(--muted); }
:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
input:focus-visible { outline: 0; border-color: var(--focus); box-shadow: 0 0 0 3px color-mix(in srgb, var(--focus) 28%, transparent); }
input[aria-invalid="true"] { border-color: var(--danger); }
input[aria-invalid="true"]:focus-visible { box-shadow: 0 0 0 3px color-mix(in srgb, var(--danger) 25%, transparent); }

.button { margin-top: 4px; display: inline-flex; align-items: center; justify-content: center; width: 100%; min-height: 46px; padding: 10px 16px; border: 0; border-radius: 8px; background: var(--accent); color: var(--on-accent); font: inherit; font-weight: 600; cursor: pointer; text-decoration: none; }
.button:hover { filter: brightness(.92); }
.button:active { filter: brightness(.85); }
.button[aria-busy="true"] { opacity: .65; cursor: progress; pointer-events: none; }

.status-icon { display: grid; place-items: center; width: 52px; height: 52px; margin: 0 auto 16px; border-radius: 14px; background: color-mix(in srgb, var(--text) 7%, transparent); color: var(--text); }
.status-icon svg { width: 26px; height: 26px; }

.alert { display: flex; gap: 10px; margin: 0 0 16px; padding: 12px 14px; border: 1px solid var(--danger-border); border-radius: 8px; background: var(--danger-bg); color: var(--danger); font-size: 14px; }
.alert-icon { flex: none; width: 18px; height: 18px; margin-top: 1px; }

.footer { display: flex; align-items: center; justify-content: center; gap: 6px; margin: 24px 0 0; padding-top: 16px; border-top: 1px solid var(--border); color: var(--muted); font-size: 12px; text-align: center; }
.footer-mark { height: 14px; width: auto; flex: none; }

@media (max-width: 480px) {
  body { align-items: start; padding: 16px 12px; }
  .card { padding: 28px 20px; box-shadow: none; }
  h1 { font-size: 24px; }
}
@media (prefers-reduced-motion: no-preference) {
  .button, input { transition: filter .12s, border-color .12s, box-shadow .12s; }
  .card { animation: rise .24s ease-out both; }
  @keyframes rise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
}
`;

// ---- Per-client design (see theme.ts: Branding.mode / Branding.layout). Appended only when a client asks for it, so a page with no
// client design is byte-for-byte what it was before. These palettes repeat the values in STYLES above on purpose (STYLES must not
// change); a unit test fails if they drift apart.

/** Forces the light palette whatever the visitor's device prefers. */
export const FORCE_LIGHT_CSS = `
:root { color-scheme: light; --bg: #f5f5f6; --card: #ffffff; --text: #171717; --muted: #5c5f66; --border: #e3e3e6; --input-border: #c9c9ce; --accent: #171717; --on-accent: #ffffff; --focus: #2563eb; --danger: #a13c3c; --danger-bg: #fbefef; --danger-border: #eccaca; }
`;

/** Forces the dark palette whatever the visitor's device prefers. */
export const FORCE_DARK_CSS = `
:root { color-scheme: dark; --bg: #0e0e10; --card: #17171a; --text: #f3f3f4; --muted: #a3a6ad; --border: #2b2b30; --input-border: #4a4a52; --accent: #f3f3f4; --on-accent: #111111; --focus: #6ea0ff; --danger: #f2a6a6; --danger-bg: #2b1819; --danger-border: #5a2b2d; }
.brand-logo { padding: 6px; background: #ffffff; }
`;

/**
 * The vertical split: a hero panel (image, headline, tagline) beside the form. Left or right is only the column order.
 * Below 860px the hero is hidden and the form is the whole page, so the form is always first on a phone.
 */
export const SPLIT_CSS = `
body.split { display: block; place-items: normal; justify-items: stretch; padding: 0; }
.split-wrap { width: 100%; min-height: 100vh; min-height: 100dvh; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.hero { position: relative; display: flex; align-items: flex-end; min-height: 100%; overflow: hidden; background: var(--accent); color: var(--on-accent); }
.hero-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.hero-scrim { position: absolute; inset: 0; background: linear-gradient(to top, rgb(0 0 0 / .82), rgb(0 0 0 / .5) 55%, rgb(0 0 0 / .18)); }
.hero-text { position: relative; width: 100%; padding: 48px 44px; color: #ffffff; text-shadow: 0 1px 3px rgb(0 0 0 / .45); }
.hero:not(.has-image) .hero-text { text-shadow: none; }
.hero:not(.has-image) .hero-text { color: var(--on-accent); }
.hero-headline { margin: 0 0 10px; font-size: 26px; line-height: 1.2; letter-spacing: -0.02em; overflow-wrap: anywhere; }
.hero-tagline { margin: 0; font-size: 15px; line-height: 1.5; opacity: .92; overflow-wrap: anywhere; }
.panel { display: grid; place-items: center; padding: 32px 24px; }
.split .card { box-shadow: none; border: 0; background: transparent; padding: 0; animation: none; }
@media (max-width: 860px) {
  .split-wrap { grid-template-columns: minmax(0, 1fr); }
  .hero { display: none; }
  .panel { align-items: start; padding: 28px 16px; }
}
`;
