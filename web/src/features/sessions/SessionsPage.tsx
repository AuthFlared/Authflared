import { useState } from "react";
import { LogOut } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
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
import { relativeTime } from "@/lib/format";
import { useRealm } from "@/features/realms/realm";
import { useSessions, type Session } from "./useSessions";

export function SessionsPage({ onNotice }: { onNotice: (message: string) => void }) {
  const realm = useRealm();
  const [target, setTarget] = useState<Session | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const { sessions, total, loading, error, hasMore, loadMore, reload, revoke } = useSessions(realm.id);

  return (
    <>
      <PageHeading title="Sessions" description="See who is signed in and end sessions that should not continue." />
      <PageStats label="Session summary" items={[{ label: "Active sessions", value: total.toLocaleString("en-US") }]} />
      <DataPanel
        title="Active sessions"
        description={`People currently signed in to ${realm.id}. Ending a session makes them sign in again; tokens already issued stay valid until they expire.`}
        footer={
          <>
            Showing {sessions.length} of {total.toLocaleString("en-US")} sessions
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
                <th scope="col">User</th>
                <th scope="col">Signed in</th>
                <th scope="col">Last active</th>
                <th scope="col">Ends</th>
                <th scope="col">Second factor</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((session) => (
                <tr key={session.id}>
                  <td>
                    <strong className="table-primary">{session.displayName || session.email || "Unknown user"}</strong>
                    <div>{session.email}</div>
                  </td>
                  <td>{relativeTime(session.startedAt)}</td>
                  <td>{relativeTime(session.lastSeenAt)}</td>
                  <td>{new Date(session.expiresAt).toLocaleString("en-US")}</td>
                  <td>
                    <StatusPill tone={session.mfa ? "success" : "muted"}>{session.mfa ? "Used" : "No"}</StatusPill>
                  </td>
                  <td>
                    <RowActions>
                      <IconButton
                        label={`End session for ${session.email || session.userId}`}
                        danger
                        onClick={() => setTarget(session)}
                      >
                        <LogOut size={15} />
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
          ) : loading && sessions.length === 0 ? (
            <LoadingState>Loading sessions…</LoadingState>
          ) : sessions.length === 0 ? (
            <EmptyState>Nobody is signed in to {realm.id} right now.</EmptyState>
          ) : null}
        </div>
      </DataPanel>

      {target && (
        <ConfirmDialog
          title="End this session?"
          confirmLabel="End session"
          onClose={() => setTarget(null)}
          onConfirm={async () => {
            const result = await revoke(target.id);
            if (result.ok) onNotice(`Session for ${target.email} ended.`);
            return result;
          }}
        >
          <strong>{target.email}</strong> will have to sign in again the next time an application sends them here.
        </ConfirmDialog>
      )}
    </>
  );
}
