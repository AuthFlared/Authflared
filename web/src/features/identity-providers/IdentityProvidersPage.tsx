import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Dialog } from "@/components/Dialog";
import {
  Button,
  DataPanel,
  EmptyState,
  IconButton,
  LoadingState,
  PageHeading,
  PageStats,
  RowActions,
  StatusPill,
  TextButton,
} from "@/components/ui";
import { useRealm } from "@/features/realms/realm";
import { IdentityProviderForm } from "./IdentityProviderForm";
import { useIdentityProviders, type IdentityProvider } from "./useIdentityProviders";

type Dialog =
  | { kind: "add" }
  | { kind: "edit"; provider: IdentityProvider }
  | { kind: "remove"; provider: IdentityProvider }
  | null;

export function IdentityProvidersPage({ onNotice }: { onNotice: (message: string) => void }) {
  const realm = useRealm();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const { providers, total, loading, error, hasMore, loadMore, reload, create, update, remove } = useIdentityProviders(
    realm.id,
  );
  const enabled = providers.filter((provider) => provider.status === "enabled").length;

  return (
    <>
      <PageHeading
        title="Identity providers"
        description="Let people sign in with an existing account from another provider."
        action={
          <Button icon={<Plus size={16} />} onClick={() => setDialog({ kind: "add" })}>
            Add provider
          </Button>
        }
      />
      <PageStats
        label="Identity provider summary"
        items={[
          { label: "Providers", value: total.toLocaleString("en-US") },
          { label: "Enabled", value: enabled.toLocaleString("en-US") },
          {
            label: "Linked people",
            value: providers.reduce((sum, provider) => sum + provider.linkedUsers, 0).toLocaleString("en-US"),
          },
        ]}
      />
      <DataPanel
        title="Connected providers"
        description={`Each enabled provider adds a “Sign in with …” button to ${realm.id}'s sign-in page. People are matched to an existing account by a verified email.`}
        footer={
          <>
            Showing {providers.length} of {total.toLocaleString("en-US")} providers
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
          <table>
            <thead>
              <tr>
                <th scope="col">Provider</th>
                <th scope="col">Issuer</th>
                <th scope="col">New accounts</th>
                <th scope="col">People</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {providers.map((provider) => (
                <tr key={provider.id}>
                  <td>
                    <TextButton onClick={() => setDialog({ kind: "edit", provider })}>
                      <strong className="table-primary">{provider.displayName}</strong>
                    </TextButton>
                    <div className="table-secondary">{provider.alias}</div>
                  </td>
                  <td>{provider.issuer}</td>
                  <td>{provider.allowSignUp ? "Created on first sign-in" : "Existing accounts only"}</td>
                  <td>{provider.linkedUsers.toLocaleString("en-US")}</td>
                  <td>
                    <StatusPill tone={provider.status === "enabled" ? "success" : "muted"}>
                      {provider.status === "enabled" ? "Enabled" : "Disabled"}
                    </StatusPill>
                  </td>
                  <td>
                    <RowActions>
                      <IconButton
                        label={`Edit ${provider.displayName}`}
                        onClick={() => setDialog({ kind: "edit", provider })}
                      >
                        <Pencil size={15} />
                      </IconButton>
                      <IconButton
                        label={`Delete ${provider.displayName}`}
                        danger
                        onClick={() => setDialog({ kind: "remove", provider })}
                      >
                        <Trash2 size={15} />
                      </IconButton>
                    </RowActions>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {error ? (
            <EmptyState>
              <span role="alert">{error}</span> <TextButton onClick={() => void reload()}>Try again</TextButton>
            </EmptyState>
          ) : loading && providers.length === 0 ? (
            <LoadingState>Loading identity providers…</LoadingState>
          ) : providers.length === 0 ? (
            <EmptyState>
              No identity providers in {realm.id} yet. Add Google, Microsoft or any OpenID Connect provider.
            </EmptyState>
          ) : null}
        </div>
      </DataPanel>

      {(dialog?.kind === "add" || dialog?.kind === "edit") && (
        <Dialog
          title={dialog.kind === "add" ? "Add provider" : `Edit ${dialog.provider.displayName}`}
          size="wide"
          onClose={() => setDialog(null)}
        >
          <IdentityProviderForm
            {...(dialog.kind === "edit" ? { provider: dialog.provider } : {})}
            existingAliases={providers.map((provider) => provider.alias)}
            onCreate={create}
            onUpdate={update}
            onDone={(saved, created) => {
              setDialog(null);
              onNotice(created ? `${saved.displayName} added.` : `${saved.displayName} updated.`);
            }}
            onCancel={() => setDialog(null)}
          />
        </Dialog>
      )}
      {dialog?.kind === "remove" && (
        <ConfirmDialog
          title={`Delete ${dialog.provider.displayName}?`}
          confirmLabel="Delete provider"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const result = await remove(dialog.provider.id);
            if (result.ok) onNotice(`${dialog.provider.displayName} deleted.`);
            return result;
          }}
        >
          The sign-in button disappears and the {dialog.provider.linkedUsers.toLocaleString("en-US")} linked
          {dialog.provider.linkedUsers === 1 ? " account is" : " accounts are"} unlinked. Nobody is deleted; people who
          have a password can still sign in.
        </ConfirmDialog>
      )}
    </>
  );
}
