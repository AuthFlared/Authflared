export type Page =
  | "Overview"
  | "Clients"
  | "Users"
  | "Audit log"
  | "Roles"
  | "Sessions"
  | "Identity providers"
  | "Webhooks"
  | "API keys"
  | "Settings"
  | "Documentation";

export const pagePaths: Record<Page, string> = {
  Overview: "/",
  Clients: "/clients",
  Users: "/users",
  "Audit log": "/audit-log",
  Settings: "/settings",
  Roles: "/roles",
  Sessions: "/sessions",
  "Identity providers": "/identity-providers",
  Webhooks: "/webhooks",
  "API keys": "/api-keys",
  Documentation: "/documentation",
};

export function pageFromPath(pathname: string): Page {
  if (pathname === "/authentication") return "Audit log"; // the page's old address
  return (Object.keys(pagePaths) as Page[]).find((page) => pagePaths[page] === pathname) ?? "Overview";
}
