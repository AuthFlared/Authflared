export type Webhook = {
  id: string;
  url: string;
  description: string;
  events: string[];
  lastDelivery: string;
  status: "Healthy" | "Failing";
};
export type ApiKey = {
  id: string;
  name: string;
  prefix: string;
  created: string;
  lastUsed: string;
  expires: string;
  scopes: string[];
  status: "Active" | "Revoked";
};

export type Option = { value: string; label: string; description?: string };

export const WEBHOOK_EVENTS: Option[] = [
  { value: "user.created", label: "user.created" },
  { value: "user.updated", label: "user.updated" },
  { value: "user.deleted", label: "user.deleted" },
  { value: "login.succeeded", label: "login.succeeded" },
  { value: "login.failed", label: "login.failed" },
  { value: "client.created", label: "client.created" },
  { value: "client.updated", label: "client.updated" },
  { value: "session.revoked", label: "session.revoked" },
];

export const API_SCOPES: Option[] = [
  { value: "users:read", label: "Read users" },
  { value: "users:write", label: "Write users" },
  { value: "clients:read", label: "Read clients" },
  { value: "clients:write", label: "Write clients" },
  { value: "events:read", label: "Read events" },
  { value: "realm:manage", label: "Manage realm" },
];

// Preview only: real secrets and keys are generated and stored server-side.
export const randomToken = (length: number) =>
  Array.from(
    { length },
    () => "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"[Math.floor(Math.random() * 62)],
  ).join("");

export function isHttpsUrl(value: string, allowLocalHttp = true) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" ||
      (allowLocalHttp && url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1"))
    );
  } catch {
    return false;
  }
}

export type FormContext<T> = { existing: T[]; onCreate: (row: T) => void; onDone: () => void; onCancel: () => void };
