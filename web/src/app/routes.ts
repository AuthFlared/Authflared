export type Page =
  | "Overview"
  | "Clients"
  | "Service accounts"
  | "Users"
  | "Audit log"
  | "Roles"
  | "Sessions"
  | "Identity providers"
  | "Settings"
  | "Documentation";

export const pagePaths: Record<Page, string> = {
  Overview: "/",
  Clients: "/clients",
  "Service accounts": "/service-accounts",
  Users: "/users",
  "Audit log": "/audit-log",
  Settings: "/settings",
  Roles: "/roles",
  Sessions: "/sessions",
  "Identity providers": "/identity-providers",
  Documentation: "/documentation",
};

export function pageFromPath(pathname: string): Page {
  if (pathname === "/authentication") return "Audit log"; // the page's old address
  return (Object.keys(pagePaths) as Page[]).find((page) => pagePaths[page] === pathname) ?? "Overview";
}
