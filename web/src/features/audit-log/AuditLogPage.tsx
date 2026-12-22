import { useState } from "react";
import { Check, Shield, X } from "lucide-react";
import { useRealm } from "@/features/realms/realm";
import {
  Button,
  DataPanel,
  EmptyState,
  LoadingState,
  PageHeading,
  PageStats,
  SearchField,
  SelectField,
  StatusPill,
  TextButton,
} from "@/components/ui";
import { relativeTime } from "@/lib/format";
import { useDebounced } from "@/hooks/useDebounced";
import { useAuditEvents, useAuditSummary, type AuditEvent } from "./useAuditEvents";

const OUTCOMES = ["All outcomes", "Successful", "Failed"];
const CATEGORIES = ["All events", "Sign-ins and tokens", "Admin changes"];
const formatCount = (value: number) => value.toLocaleString("en-US");

const EVENT_LABELS: Record<string, string> = {
  login: "Sign-in",
  authorize: "Sign-in request",
  token: "Tokens issued",
  refresh: "Tokens refreshed",
  logout: "Sign-out",
  admin_access: "Admin API access",
  "realm.create": "Realm created",
  "realm.update": "Realm updated",
  "realm.delete": "Realm deleted",
  "setup.complete": "First administrator created",
  "user.create": "User created",
  "user.update": "User updated",
  "user.delete": "User deleted",
  "user.reset_mfa": "MFA reset",
  "user.set_password": "Password set",
  "client.create": "Client registered",
  "client.update": "Client updated",
  "client.delete": "Client deleted",
  "client.rotate_secret": "Client secret rotated",
  "client.set_roles": "Required roles changed",
  "client.set_service_roles": "Service account roles changed",
  "client.set_service_scopes": "Service access changed",
  "role.set_permissions": "Role permissions changed",
  "user.role_assign": "Role given to user",
  "user.role_remove": "Role taken from user",
  "domain.create": "Email domain added",
  "domain.delete": "Email domain removed",
  "session.revoke": "Session ended by administrator",
  "signing_key.rotate": "Signing key rotated",
  "signing_key.replace": "Signing keys replaced",
};
/** The same events, for a client that is a service account. */
const SERVICE_ACCOUNT_LABELS: Record<string, string> = {
  "client.create": "Service account created",
  "client.update": "Service account updated",
  "client.delete": "Service account deleted",
  "client.rotate_secret": "Service account secret rotated",
};
const REASON_LABELS: Record<string, string> = {
  wrong_password: "Wrong password",
  unknown_user: "Unknown email",
  user_disabled: "Account disabled",
  user_invited: "Invitation not accepted",
  no_password: "No password set",
  account_locked: "Account locked",
  missing_fields: "Missing email or password",
  mfa_required: "Second factor required",
  cross_origin: "Request from another site",
  session_mismatch: "Sign-in session did not match",
  session_expired: "Sign-in session expired",
  client_unavailable: "Client unavailable",
  realm_disabled: "Realm disabled",
  unknown_client: "Unknown client",
  client_disabled: "Client disabled",
  redirect_uri_mismatch: "Unregistered redirect address",
  pkce_required: "PKCE required",
  invalid_client: "Client authentication failed",
  invalid_grant: "Invalid or used code or token",
  invalid_scope: "Invalid scope",
  invalid_request: "Invalid request",
  grant_not_allowed: "Grant not allowed",
  unsupported_grant_type: "Unsupported grant",
  unauthorized_client: "Client not allowed",
  malformed_header: "Malformed Authorization header",
  bad_signature: "Invalid token signature",
  wrong_token_type: "Wrong token type",
  token_expired: "Token expired",
  invalid_claims: "Token not valid for admin use",
  session_ended: "Signed-out session",
  user_inactive: "Administrator disabled",
  realm_protected: "Protected realm",
  last_admin: "Last administrator",
  validation_error: "Invalid input",
  user_exists: "Already exists",
  client_exists: "Already exists",
  realm_exists: "Already exists",
};
const words = (text: string) => text.replace(/[._]/g, " ").replace(/^./, (letter) => letter.toUpperCase());
export const eventLabel = ({ type, details }: Pick<AuditEvent, "type" | "details">) =>
  (details.service === true ? SERVICE_ACCOUNT_LABELS[type] : undefined) ?? EVENT_LABELS[type] ?? words(type);
export const reasonLabel = (reason: string) => REASON_LABELS[reason] ?? words(reason);

/** Who did it: the person (or administrator), or for a failed attempt the email that was tried. */
export const who = (event: AuditEvent) => event.actorEmail || (event.actorId ? "Unknown user" : "—");
/** What it was done to or with: the client for sign-ins and tokens, the thing changed for admin actions. */
const subject = (event: AuditEvent) =>
  event.category === "admin" && event.targetLabel
    ? `${event.details.service === true ? "service account" : (event.targetType ?? "item").replace("_", " ")}: ${event.targetLabel}`
    : (event.clientId ?? "—");
const shortAgent = (agent: string | null) => (agent && agent.length > 44 ? `${agent.slice(0, 44)}…` : agent);

export function AuditLogPage({ initialQuery }: { initialQuery: string }) {
  const realm = useRealm();
  const [query, setQuery] = useState(initialQuery);
  const [outcome, setOutcome] = useState(OUTCOMES[0]);
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [loadingMore, setLoadingMore] = useState(false);
  const search = useDebounced(query.trim(), 250);
  const filter = {
    search,
    outcome:
      outcome === OUTCOMES[0] ? undefined : outcome === "Successful" ? ("success" as const) : ("failure" as const),
    category:
      category === CATEGORIES[0]
        ? undefined
        : category === CATEGORIES[1]
          ? ("authentication" as const)
          : ("admin" as const),
  };
  const { events, total, loading, error, hasMore, loadMore, reload } = useAuditEvents(realm.id, filter);
  const { summary } = useAuditSummary(realm.id);
  const filtered = Boolean(search || filter.outcome || filter.category);
  const reset = () => {
    setQuery("");
    setOutcome(OUTCOMES[0]);
    setCategory(CATEGORIES[0]);
  };

  return (
    <>
      <PageHeading
        title="Audit log"
        description="Every sign-in, token request and admin change in this realm: who, what, and from where."
        action={
          <Button variant="secondary" onClick={reset}>
            Reset filters
          </Button>
        }
      />
      <PageStats
        label="Audit summary, last 24 hours"
        items={[
          { label: "Events, last 24 hours", value: summary ? formatCount(summary.total) : "—" },
          { label: "Successful", value: summary ? formatCount(summary.succeeded) : "—" },
          { label: "Failed", value: summary ? formatCount(summary.failed) : "—" },
          { label: "IP addresses", value: summary ? formatCount(summary.uniqueIps) : "—" },
        ]}
      />
      <DataPanel
        title="Event log"
        description={`Newest first in ${realm.id}`}
        tools={
          <>
            <SearchField
              label="Search the audit log"
              placeholder="Search email, IP, client, event…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <SelectField label="Filter by outcome" value={outcome} onChange={(event) => setOutcome(event.target.value)}>
              {OUTCOMES.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </SelectField>
            <SelectField
              label="Filter by kind of event"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
            >
              {CATEGORIES.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </SelectField>
          </>
        }
        footer={
          <>
            Showing {events.length} of {formatCount(total)} events <span>Kept for 90 days</span>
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
          <table className="events-table">
            <thead>
              <tr>
                <th scope="col">Event</th>
                <th scope="col">Who</th>
                <th scope="col">Client or target</th>
                <th scope="col">IP address</th>
                <th scope="col">Outcome</th>
                <th scope="col">When</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => {
                const failed = event.outcome === "failure";
                const when = new Date(event.occurredAt);
                return (
                  <tr key={event.id}>
                    <td>
                      <span className="event-kind">
                        <span className={`event-icon${failed ? " event-failed" : ""}`} aria-hidden="true">
                          {failed ? (
                            <X size={14} />
                          ) : event.category === "admin" ? (
                            <Shield size={14} />
                          ) : (
                            <Check size={14} />
                          )}
                        </span>
                        <span>
                          {eventLabel(event)}
                          {event.reason && <small className="cell-sub">{reasonLabel(event.reason)}</small>}
                        </span>
                      </span>
                    </td>
                    <td>{who(event)}</td>
                    <td>
                      {event.category === "admin" ? (
                        subject(event)
                      ) : event.clientId ? (
                        <code>{event.clientId}</code>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      {event.ip ? (
                        <>
                          <code>{event.ip}</code>
                          {event.country && <small className="cell-sub">{event.country}</small>}
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      <StatusPill tone={failed ? "error" : "success"}>{failed ? "Failed" : "Success"}</StatusPill>
                    </td>
                    <td>
                      <time dateTime={event.occurredAt} title={when.toLocaleString()}>
                        {relativeTime(event.occurredAt)}
                      </time>
                      {event.userAgent && (
                        <small className="cell-sub" title={event.userAgent}>
                          {shortAgent(event.userAgent)}
                        </small>
                      )}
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
          ) : loading && events.length === 0 ? (
            <LoadingState>Loading events…</LoadingState>
          ) : events.length === 0 ? (
            <EmptyState>
              {filtered
                ? "No events match these filters."
                : `No events in ${realm.id} yet. Sign-ins and admin changes will appear here.`}
            </EmptyState>
          ) : null}
        </div>
      </DataPanel>
    </>
  );
}
