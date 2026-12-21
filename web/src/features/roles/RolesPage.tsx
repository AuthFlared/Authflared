import { useState } from "react";
import { Plus, Trash2, Users } from "lucide-react";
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
  TextButton,
} from "@/components/ui";
import { useRealm } from "@/features/realms/realm";
import { RoleForm } from "./RoleForm";
import { RoleManager, type RoleTab } from "./RoleManager";
import { useRoles, type Role } from "./useRoles";

type Dialog = { kind: "add" } | { kind: "manage"; role: Role; tab?: RoleTab } | { kind: "remove"; role: Role } | null;

export function RolesPage({ onNotice }: { onNotice: (message: string) => void }) {
  const realm = useRealm();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const { roles, total, loading, error, hasMore, loadMore, reload, create, update, remove } = useRoles(realm.id);

  return (
    <>
      <PageHeading
        title="Roles"
        description="Label people, then limit an application to the roles that may use it."
        action={
          <Button icon={<Plus size={16} />} onClick={() => setDialog({ kind: "add" })}>
            Create role
          </Button>
        }
      />
      <PageStats label="Role summary" items={[{ label: "Roles", value: total.toLocaleString("en-US") }]} />
      <DataPanel
        title="Realm roles"
        description={`Give a role to people from its Manage dialog below; require it on an application from the Clients page. An application with no required role is open to everyone in ${realm.id}.`}
        footer={
          <>
            Showing {roles.length} of {total.toLocaleString("en-US")} roles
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
                <th scope="col">Role</th>
                <th scope="col">Description</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {roles.map((role) => (
                <tr key={role.id}>
                  <td>
                    <TextButton onClick={() => setDialog({ kind: "manage", role })}>
                      <strong className="table-primary">{role.name}</strong>
                    </TextButton>
                  </td>
                  <td>{role.description ?? "—"}</td>
                  <td>
                    <RowActions>
                      <IconButton label={`Manage ${role.name}`} onClick={() => setDialog({ kind: "manage", role })}>
                        <Users size={15} />
                      </IconButton>
                      <IconButton
                        label={`Delete ${role.name}`}
                        danger
                        onClick={() => setDialog({ kind: "remove", role })}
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
          ) : loading && roles.length === 0 ? (
            <LoadingState>Loading roles…</LoadingState>
          ) : roles.length === 0 ? (
            <EmptyState>No roles in {realm.id} yet. Create one, such as hr or marketing.</EmptyState>
          ) : null}
        </div>
      </DataPanel>

      {dialog?.kind === "add" && (
        <Dialog title="Create a role" size="wide" onClose={() => setDialog(null)}>
          <RoleForm
            onSubmit={(values) =>
              create({ name: values.name, ...(values.description ? { description: values.description } : {}) })
            }
            onDone={(role) => {
              // The next thing anyone wants after creating a role is to give it to people.
              setDialog({ kind: "manage", role, tab: "people" });
              onNotice(`Role ${role.name} created. Add people or permissions below.`);
            }}
            onCancel={() => setDialog(null)}
          />
        </Dialog>
      )}
      {dialog?.kind === "manage" && (
        <RoleManager
          realm={realm.id}
          role={dialog.role}
          {...(dialog.tab ? { initialTab: dialog.tab } : {})}
          onUpdate={update}
          onNotice={onNotice}
          onClose={() => {
            setDialog(null);
            void reload();
          }}
        />
      )}
      {dialog?.kind === "remove" && (
        <ConfirmDialog
          title={`Delete ${dialog.role.name}?`}
          confirmLabel="Delete role"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const result = await remove(dialog.role.id);
            if (result.ok) onNotice(`Role ${dialog.role.name} deleted.`);
            return result;
          }}
        >
          Everyone who holds <strong>{dialog.role.name}</strong> loses it. If an application still requires this role,
          it can't be deleted: change that application's roles first.
        </ConfirmDialog>
      )}
    </>
  );
}
