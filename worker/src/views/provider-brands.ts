import { raw, type SafeHtml } from "./html";

// The mark shown on a "Sign in with ..." button. The brand is read from the provider's issuer host, so an administrator who
// adds Google gets the Google button without choosing anything. Anything unrecognised gets a neutral key.
export type ProviderBrand = { id: "google" | "microsoft" | "generic"; icon: SafeHtml };

const svg = (inner: string, viewBox: string) =>
  raw(`<svg class="provider-icon" viewBox="${viewBox}" width="20" height="20" aria-hidden="true" focusable="false">${inner}</svg>`);

const GOOGLE = svg(
  '<path fill="#4285F4" d="M23.52 12.27c0-.85-.08-1.66-.22-2.45H12v4.64h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.58-5.17 3.58-8.81z"/><path fill="#34A853" d="M12 24c3.24 0 5.96-1.07 7.94-2.91l-3.88-3c-1.08.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.94H1.28v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.29 14.3A7.2 7.2 0 0 1 4.91 12c0-.8.14-1.57.38-2.3V6.6H1.28a12 12 0 0 0 0 10.8l4.01-3.1z"/><path fill="#EA4335" d="M12 4.77c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.6l4.01 3.1C6.23 6.88 8.88 4.77 12 4.77z"/>',
  "0 0 24 24",
);
const MICROSOFT = svg(
  '<path fill="#F25022" d="M1 1h9v9H1z"/><path fill="#7FBA00" d="M11 1h9v9h-9z"/><path fill="#00A4EF" d="M1 11h9v9H1z"/><path fill="#FFB900" d="M11 11h9v9h-9z"/>',
  "0 0 21 21",
);
const KEY = svg(
  '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4"/><path d="m11 12 8-8m-3 3 3 3"/></g>',
  "0 0 24 24",
);

const hostOf = (issuer: string) => {
  try {
    return new URL(issuer).hostname.toLowerCase();
  } catch {
    return "";
  }
};

export function providerBrand(issuer: string): ProviderBrand {
  const host = hostOf(issuer);
  if (host === "accounts.google.com") return { id: "google", icon: GOOGLE };
  if (host === "login.microsoftonline.com" || host === "login.live.com" || host.endsWith(".b2clogin.com"))
    return { id: "microsoft", icon: MICROSOFT };
  return { id: "generic", icon: KEY };
}
