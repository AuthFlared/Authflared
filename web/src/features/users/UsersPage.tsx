import { useState } from "react";
import { Fingerprint, KeyRound, Pencil, Plus, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Dialog } from "@/components/Dialog";
import { PasswordForm } from "./PasswordForm";
import { useRealm } from "@/features/realms/realm";
import { UserForm } from "./UserForm";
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
  SelectField,
  StatusPill,
  TextButton,
  type Tone,
} from "@/components/ui";
import { initialsOf, relativeTime } from "@/lib/format";
import { useDebounced } from "@/hooks/useDebounced";
import { useUsers, type User } from "./useUsers";

const FILTERS = ["All users", "Active", "Invited", "Disabled"];
const STATUSES: User["status"][] = ["active", "invited", "disabled"];
const statusLabel = (status: User["status"]) => status[0].toUpperCase() + status.slice(1);
const formatCount = (value: number) => value.toLocaleString("en-US");

type Dialog =
  | { kind: "add" }
  | { kind: "edit"; user: User }
  | { kind: "password"; user: User }
  | { kind: "remove"; user: User }
  | null;

export function UsersPage({ initialQuery, onNotice }: { initialQuery: string; onNotice: (message: string) => void }) {
  const realm = useRealm();
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState(FILTERS[0]);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const search = useDebounced(query.trim(), 250);
  const status = filter === FILTERS[0] ? undefined : (filter.toLowerCase() as User["status"]);
  const {
    users,
    total,
    summary,
    loading,
    error,
    hasMore,
    loadMore,
    reload,
    create,
    update,
    resetMfa,
    setPassword,
    remove,
  } = useUsers(realm.id, { search, status });
  const filtered = Boolean(search || status);

  // Row actions report failures as a toast; the table then refreshes itself, so it never shows stale state.
  const act = async (run: () => Promise<{ ok: boolean; message?: string }>, success: string) => {
    const result = await run();
    onNotice(result.ok ? success : (result.message ?? "Something went wrong."));
  };
  const mfaPercent = summary && summary.total > 0 ? `${Math.round((summary.mfaEnrolled / summary.total) * 100)}%` : "—";

  return (
    <>
      <PageHeading
        title="Users"
        description="Manage identities, invitations, and multi-factor enrollment."
        action={
          <Button icon={<Plus size={16} />} onClick={() => setDialog({ kind: "add" })}>
            Add user
          </Button>
        }
      />
      <PageStats
        label="User summary"
        items={[
          { label: "Total identities", value: summary ? formatCount(summary.total) : "—" },
          { label: "Active", value: summary ? formatCount(summary.active) : "—" },
          { label: "MFA enrolled", value: mfaPercent },
        ]}
      />
      <DataPanel
        title="Realm identities"
        description={`Users with access to ${realm.id}`}
        tools={
          <>
            <SearchField
              label="Search users"
              placeholder="Search by name or email…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <SelectField
              label="Filter users by status"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            >
              {FILTERS.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </SelectField>
          </>
        }
        footer={
          <>
            Showing {users.length} of {formatCount(total)} users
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
          <table className="users-table">
            <thead>
              <tr>
                <th scope="col">Identity</th>
                <th scope="col">MFA</th>
                <th scope="col">Last active</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => {
                return (
                  <tr key={user.id}>
                    <td>
                      <div className="identity-cell">
                        <span className="identity-avatar" aria-hidden="true">
                          {initialsOf(user.displayName)}
                        </span>
                        <span>
                          <strong className="table-primary">{user.displayName}</strong>
                          <small>{user.email}</small>
                        </span>
                      </div>
                    </td>
                    <td>
                      <StatusPill tone={user.mfaEnrolled ? "success" : "warn"}>
                        {user.mfaEnrolled ? "Enrolled" : "Not enrolled"}
                      </StatusPill>
                    </td>
                    <td>{relativeTime(user.lastActiveAt)}</td>
                    <td>
                      <SelectField
                        label={`Status of ${user.displayName}`}
                        value={user.status}
                        onChange={(event) => {
                          const next = event.target.value as User["status"];
                          void act(() => update(user.id, { status: next }), `${user.displayName} is now ${next}.`);
                        }}
                      >
                        {STATUSES.map((item) => (
                          <option key={item} value={item}>
                            {statusLabel(item)}
                          </option>
                        ))}
                      </SelectField>
                      {!user.hasPassword && <small className="cell-sub">No password</small>}
                    </td>
                    <td>
                      <RowActions>
                        <IconButton
                          label={`Edit ${user.displayName}`}
                          onClick={() => setDialog({ kind: "edit", user })}
                        >
                          <Pencil size={15} />
                        </IconButton>
                        <IconButton
                          label={`Set password for ${user.displayName}`}
                          onClick={() => setDialog({ kind: "password", user })}
                        >
                          <KeyRound size={15} />
                        </IconButton>
                        <IconButton
                          label={`Reset MFA for ${user.displayName}`}
                          disabled={!user.mfaEnrolled}
                          onClick={() => void act(() => resetMfa(user.id), `MFA reset for ${user.displayName}.`)}
                        >
                          <Fingerprint size={15} />
                        </IconButton>
                        <IconButton
                          label={`Remove ${user.displayName}`}
                          danger
                          onClick={() => setDialog({ kind: "remove", user })}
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
          ) : loading && users.length === 0 ? (
            <LoadingState>Loading users…</LoadingState>
          ) : users.length === 0 ? (
            <EmptyState>{filtered ? "No users match your search." : `No users in ${realm.id} yet.`}</EmptyState>
          ) : null}
        </div>
      </DataPanel>

      {dialog?.kind === "add" && (
        <Dialog title="Add a user" onClose={() => setDialog(null)}>
          <UserForm
            onSubmit={(values) => create({ ...values, displayName: values.displayName })}
            onDone={(user) => {
              setDialog(null);
              onNotice(`Invitation sent to ${user.email}.`);
            }}
            onCancel={() => setDialog(null)}
          />
        </Dialog>
      )}
      {dialog?.kind === "edit" && (
        <Dialog title={`Edit ${dialog.user.displayName}`} onClose={() => setDialog(null)}>
          <UserForm
            user={dialog.user}
            onSubmit={(values) =>
              update(dialog.user.id, {
                email: values.email,
                displayName: values.displayName,
                emailVerified: values.emailVerified,
              })
            }
            onDone={() => {
              setDialog(null);
              onNotice("User updated.");
            }}
            onCancel={() => setDialog(null)}
          />
        </Dialog>
      )}
      {dialog?.kind === "password" && (
        <Dialog title={`Set password for ${dialog.user.displayName}`} onClose={() => setDialog(null)}>
          <PasswordForm
            minLength={realm.data.passwordMinLength}
            onSubmit={(password) => setPassword(dialog.user.id, password)}
            onDone={() => {
              setDialog(null);
              onNotice(`Password set for ${dialog.user.displayName}.`);
            }}
            onCancel={() => setDialog(null)}
          />
        </Dialog>
      )}
      {dialog?.kind === "remove" && (
        <ConfirmDialog
          title={`Remove ${dialog.user.displayName}?`}
          confirmLabel="Remove user"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const result = await remove(dialog.user.id);
            if (result.ok) onNotice(`${dialog.user.displayName} removed.`);
            return result;
          }}
        >
          {dialog.user.email} will be removed from {realm.id} and lose access. This cannot be undone.
        </ConfirmDialog>
      )}
    </>
  );
}
