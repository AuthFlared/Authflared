import { useState } from "react";
import { KeyRound, Pencil, Plus, Power, ShieldCheck, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Dialog } from "@/components/Dialog";
import {
  Button,
  DataPanel,
  EmptyState,
  IconButton,
  LoadingState,
  PageHeading,
  RowActions,
  SearchField,
  StatusPill,
  TextButton,
} from "@/components/ui";
import { RotateSecretDialog } from "@/features/clients/RotateSecretDialog";
import { ServiceAccessForm } from "@/features/clients/ServiceAccessForm";
import type { Client } from "@/features/clients/useClients";
import { useRealm } from "@/features/realms/realm";
import { useDebounced } from "@/hooks/useDebounced";
import { relativeTime } from "@/lib/format";
import { ServiceAccountForm } from "./ServiceAccountForm";
import { useServiceAccounts } from "./useServiceAccounts";

type OpenDialog = { kind: "add" } | { kind: "edit" | "access" | "rotate" | "remove"; client: Client } | null;

/** The machines of a realm: clients that sign in as themselves, with what each may do. */
export function ServiceAccountsPage({
  initialQuery,
  onNotice,
}: {
  initialQuery: string;
  onNotice: (message: string) => void;
}) {
  const realm = useRealm();
  const [query, setQuery] = useState(initialQuery);
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const search = useDebounced(query.trim(), 250);
  const { accounts, total, loading, error, hasMore, loadMore, reload, create, update, rotateSecret, remove } =
    useServiceAccounts(realm.id, search);
  const close = () => setDialog(null);

  const toggle = async (client: Client) => {
    const enabling = client.status === "disabled";
    const result = await update(client.id, { status: enabling ? "enabled" : "disabled" });
    onNotice(result.ok ? `${client.name} ${enabling ? "enabled" : "disabled"}.` : result.message);
  };

  return (
    <>
      <PageHeading
        title="Service accounts"
        description="Servers, jobs and deploys that sign in as themselves, with no person involved."
        action={
          <Button icon={<Plus size={16} />} onClick={() => setDialog({ kind: "add" })}>
            Create service account
          </Button>
        }
      />
      <DataPanel
        title="Service accounts in this realm"
        description="Scopes are what an account may ask for. Roles go into its token."
        tools={
          <SearchField
            label="Search service accounts"
            placeholder="Search service accounts…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        }
        footer={
          <>
            Showing {accounts.length} of {total.toLocaleString("en-US")} service accounts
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
          <table className="service-accounts-table">
            <thead>
              <tr>
                <th scope="col">Service account</th>
                <th scope="col">Scopes</th>
                <th scope="col">Roles</th>
                <th scope="col">Secret changed</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {accounts.map(({ client, scopes, roles }) => {
                const disabled = client.status === "disabled";
                return (
                  <tr key={client.id}>
                    <td>
                      <strong className="table-primary">{client.name}</strong>
                      <code>{client.clientId}</code>
                      {client.description && <small className="cell-sub">{client.description}</small>}
                    </td>
                    <td>
                      {scopes.length > 0
                        ? scopes.map((scope) => (
                            <div key={scope}>
                              <code>{scope}</code>
                            </div>
                          ))
                        : "None"}
                    </td>
                    <td>{roles.length > 0 ? roles.map((role) => role.name).join(", ") : "None"}</td>
                    <td>{relativeTime(client.secretRotatedAt)}</td>
                    <td>
                      <StatusPill tone={disabled ? "muted" : "success"}>{disabled ? "Disabled" : "Enabled"}</StatusPill>
                    </td>
                    <td>
                      <RowActions>
                        <IconButton label={`Edit ${client.name}`} onClick={() => setDialog({ kind: "edit", client })}>
                          <Pencil size={15} />
                        </IconButton>
                        <IconButton
                          label={`Service access for ${client.name}`}
                          onClick={() => setDialog({ kind: "access", client })}
                        >
                          <ShieldCheck size={15} />
                        </IconButton>
                        <IconButton
                          label={`Rotate secret for ${client.name}`}
                          onClick={() => setDialog({ kind: "rotate", client })}
                        >
                          <KeyRound size={15} />
                        </IconButton>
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
          ) : loading && accounts.length === 0 ? (
            <LoadingState>Loading service accounts…</LoadingState>
          ) : accounts.length === 0 ? (
            <EmptyState>
              {search ? "No service accounts match your search." : `No service accounts in ${realm.id} yet.`}
            </EmptyState>
          ) : null}
        </div>
      </DataPanel>

      {dialog?.kind === "add" && (
        <Dialog title="Create a service account" onClose={close}>
          <ServiceAccountForm
            onCreate={create}
            onSetAccess={(client) => setDialog({ kind: "access", client })}
            onDone={close}
            onCancel={close}
          />
        </Dialog>
      )}
      {dialog?.kind === "edit" && (
        <Dialog title={`Edit ${dialog.client.name}`} onClose={close}>
          <ServiceAccountForm
            client={dialog.client}
            onUpdate={(patch) => update(dialog.client.id, patch)}
            onDone={() => {
              close();
              onNotice("Service account updated.");
            }}
            onCancel={close}
          />
        </Dialog>
      )}
      {dialog?.kind === "access" && (
        <Dialog title={`Service access for ${dialog.client.name}`} onClose={close}>
          <ServiceAccessForm
            realm={realm.id}
            clientRowId={dialog.client.id}
            onDone={() => {
              close();
              onNotice(`Access updated for ${dialog.client.name}.`);
              void reload();
            }}
            onCancel={close}
          />
        </Dialog>
      )}
      {dialog?.kind === "rotate" && (
        <RotateSecretDialog client={dialog.client} onRotate={() => rotateSecret(dialog.client.id)} onClose={close} />
      )}
      {dialog?.kind === "remove" && (
        <ConfirmDialog
          title={`Delete ${dialog.client.name}?`}
          confirmLabel="Delete service account"
          onClose={close}
          onConfirm={async () => {
            const result = await remove(dialog.client.id);
            if (result.ok) onNotice(`${dialog.client.name} deleted.`);
            return result;
          }}
        >
          Anything using <strong>{dialog.client.clientId}</strong> will no longer be able to get a token. This cannot be
          undone.
        </ConfirmDialog>
      )}
    </>
  );
}
