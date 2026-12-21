import { Power, Trash2 } from "lucide-react";
import { ResourcePage } from "./ResourcePage";
import { ApiKeyForm, WebhookForm } from "./ResourceForms";
import { IconButton, StatusPill } from "@/components/ui";
import type { ApiKey, Webhook } from "./resourceTypes";

type PageProps = { onNotice: (message: string) => void };
const strong = (text: string) => <strong className="table-primary">{text}</strong>;
const count = (items: string[], noun: string) => `${items.length} ${noun}${items.length === 1 ? "" : "s"}`;

export function WebhooksPage({ onNotice }: PageProps) {
  return (
    <ResourcePage<Webhook>
      title="Webhooks"
      description="Send realm events to your own services as they happen."
      panelTitle="Endpoints"
      panelDescription="HTTPS endpoints that receive event payloads"
      noun="endpoint"
      onNotice={onNotice}
      initialRows={[
        {
          id: "w1",
          url: "https://api.acme.co/hooks/auth",
          description: "Main API",
          events: ["user.created", "user.deleted"],
          lastDelivery: "2 min ago",
          status: "Healthy",
        },
        {
          id: "w2",
          url: "https://billing.acme.co/identity",
          description: "Billing sync",
          events: ["client.updated"],
          lastDelivery: "Yesterday",
          status: "Healthy",
        },
        {
          id: "w3",
          url: "https://old.acme.co/webhook",
          description: "Legacy alerts",
          events: ["login.failed"],
          lastDelivery: "3 days ago",
          status: "Failing",
        },
      ]}
      columns={[
        {
          header: "Endpoint",
          cell: (row) => (
            <>
              <code>{row.url}</code>
              {row.description && <small className="cell-sub">{row.description}</small>}
            </>
          ),
        },
        {
          header: "Events",
          cell: (row) =>
            row.events.length > 2
              ? `${row.events.slice(0, 2).join(", ")} +${row.events.length - 2}`
              : row.events.join(", "),
        },
        { header: "Last delivery", cell: (row) => row.lastDelivery },
        {
          header: "Status",
          cell: (row) => <StatusPill tone={row.status === "Healthy" ? "success" : "error"}>{row.status}</StatusPill>,
        },
      ]}
      searchText={(row) => `${row.url} ${row.description} ${row.events.join(" ")}`}
      stats={(rows) => [
        { label: "Endpoints", value: rows.length },
        { label: "Healthy", value: rows.filter((row) => row.status === "Healthy").length },
        { label: "Failing", value: rows.filter((row) => row.status === "Failing").length },
      ]}
      filter={{
        label: "Filter by status",
        allLabel: "All endpoints",
        options: ["Healthy", "Failing"],
        match: (row, option) => row.status === option,
      }}
      rowActions={(row, { remove, notify }) => (
        <IconButton
          label={`Delete endpoint ${row.url}`}
          danger
          onClick={() => {
            remove(row.id);
            notify("Endpoint removed in this preview.");
          }}
        >
          <Trash2 size={15} />
        </IconButton>
      )}
      create={{
        label: "Add endpoint",
        createdMessage: "Endpoint added in this preview.",
        form: (context) => <WebhookForm {...context} />,
      }}
    />
  );
}

export function ApiKeysPage({ onNotice }: PageProps) {
  return (
    <ResourcePage<ApiKey>
      title="API keys"
      description="Create keys for scripts and services that manage this realm."
      panelTitle="Keys"
      panelDescription="Only the key prefix is shown after creation"
      noun="key"
      onNotice={onNotice}
      initialRows={[
        {
          id: "k1",
          name: "CI deploy",
          prefix: "af_live_4k9x…",
          created: "Oct 02, 2026",
          lastUsed: "Today",
          expires: "In 90 days",
          scopes: ["clients:read", "clients:write"],
          status: "Active",
        },
        {
          id: "k2",
          name: "Terraform",
          prefix: "af_live_b71q…",
          created: "Sep 14, 2026",
          lastUsed: "3 days ago",
          expires: "Never",
          scopes: ["realm:manage"],
          status: "Active",
        },
        {
          id: "k3",
          name: "Old import script",
          prefix: "af_live_p02m…",
          created: "Jun 20, 2026",
          lastUsed: "Never",
          expires: "Expired",
          scopes: ["users:write"],
          status: "Revoked",
        },
      ]}
      columns={[
        { header: "Name", cell: (row) => strong(row.name) },
        { header: "Key", cell: (row) => <code>{row.prefix}</code> },
        { header: "Scopes", cell: (row) => count(row.scopes, "scope") },
        { header: "Expires", cell: (row) => row.expires },
        { header: "Last used", cell: (row) => row.lastUsed },
        {
          header: "Status",
          cell: (row) => <StatusPill tone={row.status === "Active" ? "success" : "muted"}>{row.status}</StatusPill>,
        },
      ]}
      searchText={(row) => `${row.name} ${row.prefix} ${row.scopes.join(" ")}`}
      stats={(rows) => [
        { label: "Total keys", value: rows.length },
        { label: "Active", value: rows.filter((row) => row.status === "Active").length },
        { label: "Revoked", value: rows.filter((row) => row.status === "Revoked").length },
      ]}
      filter={{
        label: "Filter by status",
        allLabel: "All keys",
        options: ["Active", "Revoked"],
        match: (row, option) => row.status === option,
      }}
      rowActions={(row, { update, notify }) => (
        <IconButton
          label={`${row.status === "Active" ? "Revoke" : "Restore"} ${row.name}`}
          danger={row.status === "Active"}
          onClick={() => {
            update(row.id, { status: row.status === "Active" ? "Revoked" : "Active" });
            notify("Key status updated in this preview.");
          }}
        >
          <Power size={15} />
        </IconButton>
      )}
      create={{
        label: "Create key",
        createdMessage: "API key created in this preview.",
        form: (context) => <ApiKeyForm {...context} />,
      }}
    />
  );
}
