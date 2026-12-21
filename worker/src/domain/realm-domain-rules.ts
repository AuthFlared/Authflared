// Rules for realm domains (identifier-first sign-in). Mirrors the CHECK constraint on realm_domains.domain.

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** A lowercase DNS name with at least two labels, e.g. example.com. No wildcards, ports, IPs or trailing dot. */
export function isEmailDomain(value: string): boolean {
  if (value.length < 3 || value.length > 253 || value !== value.toLowerCase()) return false;
  const labels = value.split(".");
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) return false;
  return !/^[0-9]+$/.test(labels[labels.length - 1]); // the last label is never all digits, so an IPv4 address is refused
}

/** The domain part of an email address, lowercased, or null when the address has no usable domain. */
export function domainOfEmail(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase();
  return isEmailDomain(domain) ? domain : null;
}
