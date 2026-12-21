// A tiny HTML templating helper that escapes every interpolated value by default, so a page can never be broken
// (or hijacked) by an email address, a client name, or a `state` value that contains markup.

export class SafeHtml {
  constructor(readonly value: string) {}
  toString() { return this.value; }
}

/** Marks a string as already-safe HTML. Only use it on markup you wrote yourself, never on request data. */
export const raw = (value: string) => new SafeHtml(value);

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (value: unknown) => String(value).replace(/[&<>"']/g, (char) => ESCAPES[char]);

const render = (value: unknown): string => {
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map(render).join("");
  if (value === null || value === undefined || value === false) return "";
  return escapeHtml(value);
};

/** `html\`<p>${userText}</p>\`` returns SafeHtml with `userText` escaped. Nested templates and arrays are not escaped twice. */
export const html = (strings: TemplateStringsArray, ...values: unknown[]): SafeHtml =>
  new SafeHtml(strings.reduce((out, chunk, index) => out + chunk + (index < values.length ? render(values[index]) : ""), ""));
