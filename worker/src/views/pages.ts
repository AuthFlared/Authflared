import { html, raw, type SafeHtml } from "./html";
import type { Branding } from "./theme";
import type { ProviderBrand } from "./provider-brands";

const ALERT_ICON = raw('<svg class="alert-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm-.75-11.5a.75.75 0 0 1 1.5 0v4a.75.75 0 0 1-1.5 0v-4Zm.75 7a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z" clip-rule="evenodd"/></svg>');

const LOCK_ICON = raw('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="10.5" width="15" height="9.5" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>');
const WARN_ICON = raw('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5 2.8 19.5h18.4L12 3.5Z"/><path d="M12 10v4.2"/><path d="M12 17.3v.01"/></svg>');

export type LoginPage = {
  action: string;          // where the form posts
  session: string;         // the login-session token, echoed back so the server can check it matches the cookie
  clientName: string;      // the application the user is signing in to
  email?: string;          // pre-filled from login_hint, or kept after a failed attempt
  error?: string;
  forgotPasswordUrl?: string; // shown only when this deployment can email a reset link
  emailCodeAction?: string;   // where the "Email me a sign-in code" button posts; shown only when the realm offers it
  providers?: { label: string; href: string; brand: ProviderBrand }[]; // "Sign in with ..." links, one per enabled identity provider
};

const PROVIDERS_CSS = `
.or { display: flex; align-items: center; gap: 12px; margin: 22px 0 14px; color: var(--muted); font-size: 13px; }
.or::before, .or::after { content: ""; flex: 1; height: 1px; background: var(--border); }
.providers { display: grid; gap: 10px; }
.providers .provider { position: relative; margin: 0; gap: 10px; justify-content: center; background: transparent; color: var(--text); border: 1px solid var(--input-border); font-weight: 500; }
.providers .provider:hover { filter: none; background: color-mix(in srgb, var(--text) 6%, transparent); }
.providers .provider-google { background: #fff; color: #1f1f1f; border-color: #dadce0; }
.providers .provider-google:hover { background: #f8f9fa; }
.provider-icon { flex: none; width: 20px; height: 20px; }
.providers .provider:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
`;

const EMAIL_CODE_CSS = `
.button-alt { margin-top: 10px; background: transparent; color: var(--text); border: 1px solid var(--input-border); font-weight: 500; }
.button-alt:hover { filter: none; background: color-mix(in srgb, var(--text) 6%, transparent); }
`;

/** The sign-in form. */
export function loginPage({ action, session, clientName, email = "", error, forgotPasswordUrl, emailCodeAction, providers = [] }: LoginPage): { title: string; content: SafeHtml; css?: string } {
  const css = (providers.length > 0 ? PROVIDERS_CSS : "") + (emailCodeAction ? EMAIL_CODE_CSS : "");
  return {
    title: "Sign in",
    ...(css ? { css } : {}),
    content: html`
    <h1>Sign in</h1>
    <p class="lede">to continue to <strong>${clientName}</strong></p>
    ${error ? html`<div class="alert" id="form-error" role="alert">${ALERT_ICON}<span>${error}</span></div>` : ""}
    <form method="post" action="${action}">
      <input type="hidden" name="session" value="${session}" />
      <div class="field">
        <label for="email">Email</label>
        <input id="email" name="email" type="email" value="${email}" autocomplete="username" autocapitalize="none" spellcheck="false" inputmode="email" enterkeyhint="next" placeholder="you@company.com" required ${email ? "" : raw("autofocus")} ${error ? raw('aria-describedby="form-error"') : ""} />
      </div>
      <div class="field">
        <label for="password">Password</label>
        <input id="password" name="password" type="password" autocomplete="current-password" enterkeyhint="go" required ${email ? raw("autofocus") : ""} ${error ? raw('aria-invalid="true" aria-describedby="form-error"') : ""} />
      </div>
      <button class="button" type="submit">Sign in</button>${emailCodeAction ? html`<button class="button button-alt" type="submit" formaction="${emailCodeAction}" formnovalidate>Email me a sign-in code</button>` : ""}
    </form>${forgotPasswordUrl ? html`<p class="note"><a class="link" href="${forgotPasswordUrl}">Forgot your password?</a></p>` : ""}${providers.length > 0 ? html`<div class="or" role="separator">or</div><div class="providers">${providers.map((provider) => html`<a class="button provider provider-${provider.brand.id}" href="${provider.href}">${provider.brand.icon}<span>Sign in with ${provider.label}</span></a>`)}</div>` : ""}`,
  };
}

// ---- Second step (MFA). These pages carry a little CSS of their own (MFA_CSS) so the shared stylesheet stays untouched.

const MFA_CSS = `
.code-input { text-align: center; font-size: 22px; letter-spacing: .35em; font-variant-numeric: tabular-nums; }
.qr { width: 216px; margin: 0 auto 18px; }
.qr svg { display: block; width: 100%; height: auto; border: 1px solid var(--border); border-radius: 8px; }
.setup-key { margin: 0; padding: 12px; border: 1px dashed var(--input-border); border-radius: 8px; font: 600 15px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: .08em; text-align: center; overflow-wrap: anywhere; user-select: all; }
.steps { margin: 0 0 20px; padding-left: 20px; color: var(--muted); font-size: 14px; }
.steps li { margin-bottom: 6px; }
.alt { margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--border); font-size: 14px; }
.alt summary { cursor: pointer; color: var(--muted); }
.alt form { margin-top: 12px; }
.link { color: var(--text); text-decoration: underline; text-underline-offset: 3px; }
.codes { margin: 0 0 18px; padding: 14px; list-style: none; display: grid; grid-template-columns: 1fr 1fr; gap: 8px 16px; border: 1px solid var(--border); border-radius: 8px; font: 600 14px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: .06em; }
.note { margin: 0 0 16px; color: var(--muted); font-size: 14px; }
`;

export type MfaChallengePage = { action: string; session: string; error?: string };

/** The second step for someone who has an authenticator: a six-digit code, or (folded away) a recovery code. */
export function mfaChallengePage({ action, session, error }: MfaChallengePage): { title: string; content: SafeHtml; css: string } {
  return {
    title: "Verification code",
    css: MFA_CSS,
    content: html`
    <h1>Verification code</h1>
    <p class="lede">Enter the 6-digit code from your authenticator app.</p>
    ${error ? html`<div class="alert" id="form-error" role="alert">${ALERT_ICON}<span>${error}</span></div>` : ""}
    <form method="post" action="${action}">
      <input type="hidden" name="session" value="${session}" />
      <input type="hidden" name="kind" value="code" />
      <div class="field">
        <label for="code">Code</label>
        <input id="code" class="code-input" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" spellcheck="false" enterkeyhint="go" required autofocus ${error ? raw('aria-invalid="true" aria-describedby="form-error"') : ""} />
      </div>
      <button class="button" type="submit">Verify</button>
    </form>
    <details class="alt">
      <summary>Lost your device? Use a recovery code</summary>
      <form method="post" action="${action}">
        <input type="hidden" name="session" value="${session}" />
        <input type="hidden" name="kind" value="recovery" />
        <div class="field">
          <label for="recovery">Recovery code</label>
          <input id="recovery" name="code" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="24" placeholder="XXXXX-XXXXX" required />
        </div>
        <button class="button" type="submit">Use recovery code</button>
      </form>
    </details>`,
  };
}

export type MfaEnrollPage = { action: string; session: string; setupKey: string; otpauthUri: string; qrSvg?: string | null; error?: string };

/** First sign-in under a realm that requires MFA: add the account to an authenticator app, then prove it works. */
export function mfaEnrollPage({ action, session, setupKey, otpauthUri, qrSvg, error }: MfaEnrollPage): { title: string; content: SafeHtml; css: string } {
  return {
    title: "Set up two-step verification",
    css: MFA_CSS,
    content: html`
    <h1>Set up verification</h1>
    <p class="lede">This realm needs a second step when you sign in.</p>
    <ol class="steps">
      <li>Open an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy...).</li>
      ${qrSvg ? html`<li>Scan this QR code with the app.</li>` : html`<li>Add an account with the setup key below, or <a class="link" href="${otpauthUri}">open it in the app on this device</a>.</li>`}
      <li>Type the 6-digit code the app shows.</li>
    </ol>
    ${qrSvg ? html`<div class="qr">${raw(qrSvg)}</div>` : ""}
    <div class="field">
      <label for="setup-key">${qrSvg ? "Can't scan? Enter this setup key instead" : "Setup key"}</label>
      <p class="setup-key" id="setup-key">${setupKey}</p>
      ${qrSvg ? html`<p class="note"><a class="link" href="${otpauthUri}">Or open it in the app on this device</a></p>` : ""}
    </div>
    ${error ? html`<div class="alert" id="form-error" role="alert">${ALERT_ICON}<span>${error}</span></div>` : ""}
    <form method="post" action="${action}">
      <input type="hidden" name="session" value="${session}" />
      <input type="hidden" name="kind" value="enroll" />
      <div class="field">
        <label for="code">Code from the app</label>
        <input id="code" class="code-input" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" spellcheck="false" enterkeyhint="go" required autofocus ${error ? raw('aria-invalid="true" aria-describedby="form-error"') : ""} />
      </div>
      <button class="button" type="submit">Turn on verification</button>
    </form>`,
  };
}

export type RecoveryCodesPage = { action: string; session: string; codes: string[] };

/** Shown once, right after enrollment. The codes are not stored anywhere readable, so this page is the only chance to save them. */
export function recoveryCodesPage({ action, session, codes }: RecoveryCodesPage): { title: string; content: SafeHtml; css: string } {
  return {
    title: "Save your recovery codes",
    css: MFA_CSS,
    content: html`
    <h1>Save your recovery codes</h1>
    <p class="note">If you lose your authenticator, each of these codes signs you in once. They are shown only now: keep them somewhere safe.</p>
    <ol class="codes">${codes.map((code) => html`<li>${code}</li>`)}</ol>
    <form method="post" action="${action}">
      <input type="hidden" name="session" value="${session}" />
      <input type="hidden" name="kind" value="continue" />
      <button class="button" type="submit">I have saved them, continue</button>
    </form>`,
  };
}

export type InvitePage = { action: string; email: string; minLength: number; error?: string };

/** Where someone who was invited chooses their first password. */
export function invitePage({ action, email, minLength, error }: InvitePage): { title: string; content: SafeHtml } {
  return {
    title: "Set your password",
    content: html`
    <h1>Set your password</h1>
    <p class="lede">for <strong>${email}</strong></p>
    ${error ? html`<div class="alert" id="form-error" role="alert">${ALERT_ICON}<span>${error}</span></div>` : ""}
    <form method="post" action="${action}">
      <div class="field">
        <label for="password">New password</label>
        <input id="password" name="password" type="password" autocomplete="new-password" minlength="${String(minLength)}" maxlength="1024" required autofocus ${error ? raw('aria-invalid="true" aria-describedby="form-error"') : ""} />
      </div>
      <div class="field">
        <label for="confirm">Confirm password</label>
        <input id="confirm" name="confirm" type="password" autocomplete="new-password" maxlength="1024" required />
      </div>
      <button class="button" type="submit">Set password</button>
    </form>`,
  };
}

/** Shown after a password is set when the application did not ask for the person to be sent back to it. */
export function invitationDonePage(): { title: string; content: SafeHtml } {
  return {
    title: "Password set",
    content: html`
    <div class="status-icon" aria-hidden="true">${LOCK_ICON}</div>
    <h1>Password set</h1>
    <p class="lede">You can now sign in with your email address and this password.</p>`,
  };
}

export type SetupPage = { action: string; minLength: number; email?: string; error?: string };

/** First-run setup: whoever deployed Authflared creates their administrator account. */
export function setupPage({ action, minLength, email = "", error }: SetupPage): { title: string; content: SafeHtml } {
  return {
    title: "Set up Authflared",
    content: html`
    <h1>Set up Authflared</h1>
    <p class="lede">Create your administrator account.</p>
    ${error ? html`<div class="alert" id="form-error" role="alert">${ALERT_ICON}<span>${error}</span></div>` : ""}
    <form method="post" action="${action}">
      <div class="field">
        <label for="email">Email</label>
        <input id="email" name="email" type="email" value="${email}" autocomplete="username" autocapitalize="none" spellcheck="false" inputmode="email" maxlength="254" placeholder="you@company.com" required autofocus ${error ? raw('aria-describedby="form-error"') : ""} />
      </div>
      <div class="field">
        <label for="password">Password (at least ${String(minLength)} characters)</label>
        <input id="password" name="password" type="password" autocomplete="new-password" minlength="${String(minLength)}" maxlength="1024" required ${error ? raw('aria-describedby="form-error"') : ""} />
      </div>
      <div class="field">
        <label for="confirm">Confirm password</label>
        <input id="confirm" name="confirm" type="password" autocomplete="new-password" maxlength="1024" required />
      </div>
      <button class="button" type="submit">Create administrator</button>
    </form>`,
  };
}

/** Shown instead of the sign-in page while nobody has opened the setup link yet. */
export function setupNeededPage({ origin }: { origin: string }): { title: string; content: SafeHtml; css: string } {
  return {
    title: "Finish setting up Authflared",
    css: MFA_CSS,
    content: html`
    <h1>Finish setting up Authflared</h1>
    <p class="lede">It is deployed, but it has no administrator yet. Your setup link is in the deployment log.</p>
    <ol class="steps">
      <li>In the Cloudflare dashboard, open <strong>Workers &amp; Pages</strong> and select this Worker.</li>
      <li>Open its latest build and scroll to the end of the log.</li>
      <li>Open the link under <strong>FINISH SETTING UP AUTHFLARED</strong> and create your administrator account.</li>
    </ol>
    <p class="note">The link works once, for 24 hours. For a new one, retry the build, or run this in your copy of the project:</p>
    <p class="setup-key">npm run setup-link -- ${origin}</p>`,
  };
}

/** Shown once the first administrator exists. */
export function setupDonePage({ email }: { email: string }): { title: string; content: SafeHtml } {
  return {
    title: "Authflared is ready",
    content: html`
    <div class="status-icon" aria-hidden="true">${LOCK_ICON}</div>
    <h1>Authflared is ready</h1>
    <p class="lede">Sign in to the admin console as <strong>${email}</strong>.</p>
    <a class="button" href="/admin">Go to the admin console</a>`,
  };
}

export type ForgotPasswordPage = { action: string; email?: string; error?: string };

/** Where someone who forgot their password asks for a reset link. */
export function forgotPasswordPage({ action, email = "", error }: ForgotPasswordPage): { title: string; content: SafeHtml } {
  return {
    title: "Reset your password",
    content: html`
    <h1>Reset your password</h1>
    <p class="lede">Enter your email address and we will send you a link to choose a new one.</p>
    ${error ? html`<div class="alert" id="form-error" role="alert">${ALERT_ICON}<span>${error}</span></div>` : ""}
    <form method="post" action="${action}">
      <div class="field">
        <label for="email">Email</label>
        <input id="email" name="email" type="email" value="${email}" autocomplete="username" autocapitalize="none" spellcheck="false" inputmode="email" enterkeyhint="send" placeholder="you@company.com" required autofocus ${error ? raw('aria-invalid="true" aria-describedby="form-error"') : ""} />
      </div>
      <button class="button" type="submit">Send reset link</button>
    </form>`,
  };
}

/** The same answer whether or not the address belongs to anyone, so the form cannot be used to find out who has an account. */
export function forgotPasswordSentPage(): { title: string; content: SafeHtml } {
  return {
    title: "Check your email",
    content: html`
    <div class="status-icon" aria-hidden="true">${LOCK_ICON}</div>
    <h1>Check your email</h1>
    <p class="lede">If that address belongs to an account, we have sent a link to reset the password. It works once and expires in an hour.</p>`,
  };
}

export type ResetPasswordPage = { action: string; email: string; minLength: number; error?: string };

/** Where someone who forgot their password chooses a new one. */
export function resetPasswordPage({ action, email, minLength, error }: ResetPasswordPage): { title: string; content: SafeHtml } {
  return {
    title: "Choose a new password",
    content: html`
    <h1>Choose a new password</h1>
    <p class="lede">for <strong>${email}</strong></p>
    ${error ? html`<div class="alert" id="form-error" role="alert">${ALERT_ICON}<span>${error}</span></div>` : ""}
    <form method="post" action="${action}">
      <div class="field">
        <label for="password">New password</label>
        <input id="password" name="password" type="password" autocomplete="new-password" minlength="${String(minLength)}" maxlength="1024" required autofocus ${error ? raw('aria-invalid="true" aria-describedby="form-error"') : ""} />
      </div>
      <div class="field">
        <label for="confirm">Confirm password</label>
        <input id="confirm" name="confirm" type="password" autocomplete="new-password" maxlength="1024" required />
      </div>
      <button class="button" type="submit">Change password</button>
    </form>`,
  };
}

/** Shown after a password is reset when the application did not ask for the person to be sent back to it. */
export function passwordResetDonePage(): { title: string; content: SafeHtml } {
  return {
    title: "Password changed",
    content: html`
    <div class="status-icon" aria-hidden="true">${LOCK_ICON}</div>
    <h1>Password changed</h1>
    <p class="lede">You have been signed out everywhere. Sign in again with your email address and the new password.</p>`,
  };
}

export type SignOutPage = { action: string; idTokenHint?: string; postLogoutRedirectUri?: string; state?: string };

/** Asks before signing out when the request came with no proof of who is asking, so a link on another site cannot sign people out. */
export function signOutPage({ action, idTokenHint, postLogoutRedirectUri, state }: SignOutPage): { title: string; content: SafeHtml } {
  return {
    title: "Sign out",
    content: html`
    <div class="status-icon" aria-hidden="true">${LOCK_ICON}</div>
    <h1>Sign out?</h1>
    <p class="lede">You will be signed out of every application that uses this sign-in.</p>
    <form method="post" action="${action}">
      ${idTokenHint ? html`<input type="hidden" name="id_token_hint" value="${idTokenHint}" />` : ""}
      ${postLogoutRedirectUri ? html`<input type="hidden" name="post_logout_redirect_uri" value="${postLogoutRedirectUri}" />` : ""}
      ${state ? html`<input type="hidden" name="state" value="${state}" />` : ""}
      <button class="button" type="submit">Sign out</button>
    </form>`,
  };
}

/** Shown after signing out when the application did not ask for the person to be sent back to it. */
export function signedOutPage(): { title: string; content: SafeHtml } {
  return {
    title: "Signed out",
    content: html`
    <div class="status-icon" aria-hidden="true">${LOCK_ICON}</div>
    <h1>Signed out</h1>
    <p class="lede">You have been signed out. You can close this tab.</p>`,
  };
}

/**
 * A page for a request that cannot be sent back to the application (unknown client, redirect URI that does not match).
 * It must never redirect, because the redirect target is the thing we could not trust.
 */
export function errorPage({ title, message, icon = "warning" }: { title: string; message: string; icon?: "warning" | "lock" }): { title: string; content: SafeHtml } {
  return {
    title,
    content: html`
    <div class="status-icon" aria-hidden="true">${icon === "lock" ? LOCK_ICON : WARN_ICON}</div>
    <h1>${title}</h1>
    <p class="lede">${message}</p>`,
  };
}

/** For pages with no realm (an unknown realm in the URL). With no logo set, the layout shows the Authflared mark. */
export const NO_BRANDING: Branding = { displayName: "Authflared", logoUrl: null, accentColor: null };

export type EmailCodePage = {
  action: string;       // where the code is checked
  resendAction: string; // where "send a new code" posts
  session: string;
  email: string;
  error?: string;
  notice?: string;      // e.g. "A code was sent a moment ago"
};

/** "Sign in with an email code": type the six digits that were just emailed. The wording never says whether the address has an account. */
export function emailCodePage({ action, resendAction, session, email, error, notice }: EmailCodePage): { title: string; content: SafeHtml; css: string } {
  return {
    title: "Check your email",
    css: MFA_CSS,
    content: html`
    <h1>Check your email</h1>
    <p class="lede">If <strong>${email}</strong> can sign in here, we sent it a 6-digit code. It expires in 10 minutes.</p>
    ${error ? html`<div class="alert" id="form-error" role="alert">${ALERT_ICON}<span>${error}</span></div>` : ""}
    ${notice ? html`<p class="note">${notice}</p>` : ""}
    <form method="post" action="${action}">
      <input type="hidden" name="session" value="${session}" />
      <div class="field">
        <label for="code">Code</label>
        <input id="code" class="code-input" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" spellcheck="false" enterkeyhint="go" required autofocus ${error ? raw('aria-invalid="true" aria-describedby="form-error"') : ""} />
      </div>
      <button class="button" type="submit">Sign in</button>
    </form>
    <form class="alt" method="post" action="${resendAction}">
      <input type="hidden" name="session" value="${session}" />
      <input type="hidden" name="email" value="${email}" />
      <button class="link" type="submit" style="background:none;border:0;padding:0;cursor:pointer;font:inherit">Send a new code</button>
    </form>`,
  };
}
