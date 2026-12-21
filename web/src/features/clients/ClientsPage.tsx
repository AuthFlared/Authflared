import { useState } from "react";
import { Bot, KeyRound, Pencil, Plus, Power, ShieldCheck, Trash2 } from "lucide-react";
import { ClientForm } from "./ClientForm";
import { ClientRolesForm } from "@/features/roles/RolePickerDialogs";
import { ServiceAccessForm } from "./ServiceAccessForm";
import { hasServiceAccess, isServiceClient } from "./serviceAccess";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Dialog } from "@/components/Dialog";
import { useRealm } from "@/features/realms/realm";
import {
  Button,
  DataPanel,
  EmptyState,
  LoadingState,
  IconButton,
  PageHeading,
  PageStats,
  RowActions,
  SearchField,
  SecretBox,
  SelectField,
  StatusPill,
  TextButton,
} from "@/components/ui";
import { useDebounced } from "@/hooks/useDebounced";
import { useClients, type Client, type ClientSummary } from "./useClients";

const PROTOCOL_FILTERS = [
  { label: "All protocols" },
  { label: "OpenID Connect", value: "oidc" as const },
  { label: "OAuth 2.0", value: "oauth2" as const },
];
export const protocolLabel = (protocol: Client["protocol"]) => (protocol === "oidc" ? "OpenID Connect" : "OAuth 2.0");
const typeLabel = (client: Client) =>
  isServiceClient(client) ? "Service" : client.type === "confidential" ? "Confidential" : "Public";
const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "2-digit" });
const formatCount = (value: number) => value.toLocaleString("en-US");

type Dialog =
  | { kind: "add" }
  | { kind: "edit"; client: Client }
  | { kind: "access"; client: Client }
  | { kind: "service"; client: Client }
  | { kind: "remove"; client: Client }
  | { kind: "rotate"; client: Client }
  | { kind: "secret"; client: Client; secret: string }
  | null;

export function ClientsPage({
  summary,
  onChanged,
  initialQuery,
  onNotice,
}: {
  summary: ClientSummary | null;
  onChanged: () => void;
  initialQuery: string;
  onNotice: (message: string) => void;
}) {
  const realm = useRealm();
  const [query, setQuery] = useState(initialQuery);
  const [protocolFilter, setProtocolFilter] = useState(PROTOCOL_FILTERS[0].label);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const search = useDebounced(query.trim(), 250);
  const protocol = PROTOCOL_FILTERS.find((item) => item.label === protocolFilter)?.value;
  const { clients, total, loading, error, hasMore, loadMore, reload, create, update, rotateSecret, remove } =
    useClients(realm.id, { search, protocol }, onChanged);
  const filtered = Boolean(search || protocol);

  // Row actions report failures as a toast; the table then refreshes itself, so it never shows stale state.
  const toggle = async (client: Client) => {
    const enabling = client.status === "disabled";
    const result = await update(client.id, { status: enabling ? "enabled" : "disabled" });
    onNotice(result.ok ? `${client.name} ${enabling ? "enabled" : "disabled"}.` : result.message);
  };

  return (
    <>
      <PageHeading
        title="Clients"
        description="Manage applications that authenticate with this realm."
        action={
          <Button icon={<Plus size={16} />} onClick={() => setDialog({ kind: "add" })}>
            Register client
          </Button>
        }
      />
      <PageStats
        label="Client summary"
        items={[
          { label: "Total clients", value: summary ? formatCount(summary.total) : "—" },
          { label: "OpenID Connect", value: summary ? formatCount(summary.oidc) : "—" },
          { label: "Confidential", value: summary ? formatCount(summary.confidential) : "—" },
        ]}
      />
      <DataPanel
        title="Registered clients"
        description="OAuth 2.0 and OpenID Connect applications"
        tools={
          <>
            <SearchField
              label="Search clients"
              placeholder="Search clients…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <SelectField
              label="Filter by protocol"
              value={protocolFilter}
              onChange={(event) => setProtocolFilter(event.target.value)}
            >
              {PROTOCOL_FILTERS.map((item) => (
                <option key={item.label}>{item.label}</option>
              ))}
            </SelectField>
          </>
        }
        footer={
          <>
            Showing {clients.length} of {formatCount(total)} clients
            {hasMore && (
              <TextButton
                loading={loadingMore}
                onClick={() => {
                  setLoadingMore(true);
                  void loadMore().finally(() => setLoadingMore(false));
                }}
              >
                Load more
              </TextButton>
            )}
          </>
        }
      >
        <div className="table-scroll">
          <table className="clients-table">
            <thead>
              <tr>
                <th scope="col">Client</th>
                <th scope="col">Client ID</th>
                <th scope="col">Protocol</th>
                <th scope="col">Type</th>
                <th scope="col">Created</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {clients.map((client) => {
                const disabled = client.status === "disabled";
                return (
                  <tr key={client.id}>
                    <td>
                      <strong className="table-primary">{client.name}</strong>
                      {client.description && <small className="cell-sub">{client.description}</small>}
                    </td>
                    <td>
                      <code>{client.clientId}</code>
                    </td>
                    <td>{protocolLabel(client.protocol)}</td>
                    <td>{typeLabel(client)}</td>
                    <td>{formatDate(client.createdAt)}</td>
                    <td>
                      <StatusPill tone={disabled ? "muted" : "success"}>{disabled ? "Disabled" : "Enabled"}</StatusPill>
                    </td>
                    <td>
                      <RowActions>
                        <IconButton label={`Edit ${client.name}`} onClick={() => setDialog({ kind: "edit", client })}>
                          <Pencil size={15} />
                        </IconButton>
                        <IconButton
                          label={
                            isServiceClient(client) ? `Service access for ${client.name}` : `Who can use ${client.name}`
                          }
                          onClick={() => setDialog({ kind: "access", client })}
                        >
                          <ShieldCheck size={15} />
                        </IconButton>
                        {hasServiceAccess(client) && !isServiceClient(client) ? (
                          // An application that also acts as itself: people use it, and it has service access of its own.
                          <IconButton
                            label={`Service access for ${client.name}`}
                            onClick={() => setDialog({ kind: "service", client })}
                          >
                            <Bot size={15} />
                          </IconButton>
                        ) : (
                          <span className="row-action-spacer" aria-hidden="true" />
                        )}
                        {client.type === "confidential" ? (
                          <IconButton
                            label={`Rotate secret for ${client.name}`}
                            onClick={() => setDialog({ kind: "rotate", client })}
                          >
                            <KeyRound size={15} />
                          </IconButton>
                        ) : (
                          // Public clients have no secret. An empty slot keeps the other icons lined up with the rows above and below.
                          <span className="row-action-spacer" aria-hidden="true" />
                        )}
                        <IconButton
                          label={`${disabled ? "Enable" : "Disable"} ${client.name}`}
                          onClick={() => void toggle(client)}
                        >
                          <Power size={15} />
                        </IconButton>
                        <IconButton
                          label={`Delete ${client.name}`}
                          danger
                          onClick={() => setDialog({ kind: "remove", client })}
                        >
                          <Trash2 size={15} />
                        </IconButton>
                      </RowActions>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {error ? (
            <EmptyState>
              <span role="alert">{error}</span> <TextButton onClick={() => void reload()}>Try again</TextButton>
            </EmptyState>
          ) : loading && clients.length === 0 ? (
            <LoadingState>Loading clients…</LoadingState>
          ) : clients.length === 0 ? (
            <EmptyState>{filtered ? "No clients match your search." : `No clients in ${realm.id} yet.`}</EmptyState>
          ) : null}
        </div>
      </DataPanel>

      {dialog?.kind === "add" && (
        <Dialog title="Register a client" size="wide" onClose={() => setDialog(null)}>
          <ClientForm onCreate={create} onDone={() => setDialog(null)} onCancel={() => setDialog(null)} />
        </Dialog>
      )}
      {dialog?.kind === "edit" && (
        <Dialog title={`Edit ${dialog.client.name}`} size="wide" onClose={() => setDialog(null)}>
          <ClientForm
            client={dialog.client}
            onUpdate={(patch) => update(dialog.client.id, patch)}
            onDone={() => {
              setDialog(null);
              onNotice("Client updated.");
            }}
            onCancel={() => setDialog(null)}
          />
        </Dialog>
      )}
      {((dialog?.kind === "access" && isServiceClient(dialog.client)) || dialog?.kind === "service") && (
        <Dialog title={`Service access for ${dialog.client.name}`} onClose={() => setDialog(null)}>
          <ServiceAccessForm
            realm={realm.id}
            clientRowId={dialog.client.id}
            onDone={() => {
              setDialog(null);
              onNotice(`Access updated for ${dialog.client.name}.`);
            }}
            onCancel={() => setDialog(null)}
          />
        </Dialog>
      )}
      {dialog?.kind === "access" && !isServiceClient(dialog.client) && (
        <Dialog title={`Who can use ${dialog.client.name}`} onClose={() => setDialog(null)}>
          <ClientRolesForm
            realm={realm.id}
            clientId={dialog.client.id}
            onDone={() => {
              setDialog(null);
              onNotice(`Access updated for ${dialog.client.name}.`);
            }}
            onCancel={() => setDialog(null)}
          />
        </Dialog>
      )}
      {dialog?.kind === "remove" && (
        <ConfirmDialog
          title={`Delete ${dialog.client.name}?`}
          confirmLabel="Delete client"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const result = await remove(dialog.client.id);
            if (result.ok) onNotice(`${dialog.client.name} deleted.`);
            return result;
          }}
        >
          Applications using <strong>{dialog.client.clientId}</strong> will stop being able to sign users in. This
          cannot be undone.
        </ConfirmDialog>
      )}
      {dialog?.kind === "rotate" && (
        <ConfirmDialog
          title={`Rotate secret for ${dialog.client.name}?`}
          confirmLabel="Rotate secret"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const result = await rotateSecret(dialog.client.id);
            // Closing the confirm dialog and opening the reveal dialog happen together, so the secret is never lost between them.
            if (result.ok && result.value.secret)
              setTimeout(
                () => setDialog({ kind: "secret", client: result.value.client, secret: result.value.secret! }),
                0,
              );
            return result;
          }}
        >
          The current secret stops working immediately. Update every application that uses it with the new secret.
        </ConfirmDialog>
      )}
      {dialog?.kind === "secret" && (
        <Dialog title="New client secret" onClose={() => setDialog(null)}>
          <div className="dialog-form">
            <p className="form-success" role="status">
              Secret rotated for {dialog.client.name}.
            </p>
            <SecretBox label="Client secret" value={dialog.secret} note="Copy it now. It won't be shown again." warn />
            <div className="dialog-actions">
              <Button onClick={() => setDialog(null)}>Done</Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
