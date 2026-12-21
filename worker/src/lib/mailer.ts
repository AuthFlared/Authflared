// Outgoing email through Cloudflare Email Service (the `EMAIL` send_email binding in wrangler.jsonc). Authflared only sends
// password reset links, so this does one thing: deliver a plain-text message. It never throws and never logs an address or a
// link, because both identify a person.
export type Mail = { to: string; fromName: string; subject: string; text: string };

/** Whether this deployment can send email. "Forgot password?" is only offered when it can. */
export const mailerConfigured = (env: Env): boolean => Boolean(env.EMAIL && env.MAIL_FROM?.trim());

/** Header values must stay on one line, whatever a realm's display name contains. */
export const oneLine = (value: string) => value.replace(/[\r\n]+/g, " ").trim();

/** True when Cloudflare accepted the message. */
export async function sendMail(env: Env, mail: Mail): Promise<boolean> {
  if (!mailerConfigured(env)) return false;
  try {
    await env.EMAIL.send({
      from: { name: oneLine(mail.fromName), email: env.MAIL_FROM!.trim() },
      to: mail.to,
      subject: oneLine(mail.subject),
      text: mail.text,
    });
    return true;
  } catch {
    console.warn("email send failed");
    return false;
  }
}
