import type { ReactNode } from "react";
import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  LockKeyhole,
  Plus,
  Settings2,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import type { Page } from "@/app/routes";
import {
  Button,
  DataPanel,
  EmptyState,
  LoadingState,
  PageHeading,
  Spinner,
  StatusPill,
  TextButton,
  type Tone,
} from "@/components/ui";
import { eventLabel, reasonLabel, who } from "@/features/audit-log/AuditLogPage";
import { useAuditEvents, useAuditSummary } from "@/features/audit-log/useAuditEvents";
import { useRecentClients } from "@/features/clients/useClients";
import { useRealm } from "@/features/realms/realm";
import { useUserSummary } from "@/features/users/useUsers";
import { relativeTime } from "@/lib/format";

const formatCount = (value: number) => value.toLocaleString("en-US");

export function OverviewPage({ status, goTo }: { status: string; goTo: (page: Page) => void }) {
  const realm = useRealm();
  const clients = useRecentClients(realm.id, 3);
  const { summary: userSummary } = useUserSummary(realm.id);
  const { summary: auditSummary } = useAuditSummary(realm.id);
  const recent = useAuditEvents(realm.id, { search: "" }, 5);
  const healthy = status === "ok";
  const checking = status === "checking…";
  const tone: Tone = healthy ? "success" : checking ? "warn" : "error";
  return (
    <>
      <PageHeading
        title="Realm overview"
        description="Manage users, clients, and authentication for this realm."
        action={
          <Button icon={<Plus size={16} />} onClick={() => goTo("Clients")}>
            Add client
          </Button>
        }
      />
      <section className="status-banner" aria-label="Identity API status" role="status" aria-live="polite">
        <div className="status-main">
          <span className="status-icon" aria-hidden="true">
            <ShieldCheck size={19} />
          </span>
          <div>
            <strong>
              {healthy
                ? "Identity services operational"
                : checking
                  ? "Checking identity services"
                  : "Identity API unavailable"}
            </strong>
            <span>
              {healthy
                ? "Your realm is ready to authenticate requests."
                : checking
                  ? "Checking the AuthFlared health endpoint."
                  : "Could not reach the AuthFlared health endpoint."}
            </span>
          </div>
        </div>
        <div className="status-right">
          {checking ? <Spinner /> : <span className={`health-dot is-${tone === "success" ? "online" : "offline"}`} />}
          <span>API {status}</span>
          <span className="banner-divider" />
          <span>Health check</span>
        </div>
      </section>
      <section className="metrics-grid" aria-label="Realm metrics">
        <MetricCard
          label="Realm users"
          value={userSummary ? formatCount(userSummary.total) : "—"}
          trend="12.8%"
          up
          period="this month"
          icon={<Users size={17} />}
        />
        <MetricCard
          label="Events"
          value={auditSummary ? formatCount(auditSummary.total) : "—"}
          period="last 24 hours"
          icon={<LockKeyhole size={17} />}
        />
        <MetricCard
          label="Failed events"
          value={auditSummary ? formatCount(auditSummary.failed) : "—"}
          period="last 24 hours"
          icon={<Activity size={17} />}
        />
      </section>
      <section className="content-grid">
        <DataPanel
          title="Recent events"
          description="Authentication and administration events"
          action={
            <TextButton onClick={() => goTo("Audit log")}>
              View audit log <ArrowRight size={14} />
            </TextButton>
          }
        >
          {recent.events.length > 0 ? (
            <ul className="activity-list">
              {recent.events.map((event) => (
                <ActivityRow
                  key={event.id}
                  icon={
                    event.outcome === "failure" ? (
                      <X size={15} />
                    ) : event.category === "admin" ? (
                      <Settings2 size={15} />
                    ) : (
                      <LockKeyhole size={15} />
                    )
                  }
                  title={eventLabel(event.type)}
                  detail={[who(event), event.reason && reasonLabel(event.reason)].filter(Boolean).join(" · ")}
                  time={relativeTime(event.occurredAt)}
                />
              ))}
            </ul>
          ) : recent.loading ? (
            <LoadingState>Loading events…</LoadingState>
          ) : (
            <EmptyState>No events yet. Sign-ins and admin changes will appear here.</EmptyState>
          )}
        </DataPanel>
        <DataPanel
          title="Identity clients"
          description="OAuth 2.0 and OpenID Connect"
          action={
            <TextButton onClick={() => goTo("Clients")}>
              All clients <ArrowRight size={14} />
            </TextButton>
          }
        >
          <ul className="app-list">
            {clients.map((client) => (
              <li className="app-row" key={client.id}>
                <span className="app-logo app-logo-muted" aria-hidden="true">
                  {client.name[0].toUpperCase()}
                </span>
                <div className="app-details">
                  <strong>{client.name}</strong>
                  <span>
                    {client.protocol === "oidc" ? "OpenID Connect" : "OAuth 2.0"} ·{" "}
                    {client.type === "confidential" ? "Confidential" : "Public"}
                  </span>
                </div>
                <StatusPill tone={client.status === "disabled" ? "muted" : "success"}>
                  {client.status === "disabled" ? "Disabled" : "Enabled"}
                </StatusPill>
              </li>
            ))}
          </ul>
        </DataPanel>
      </section>
    </>
  );
}

function MetricCard({
  label,
  value,
  unit,
  trend,
  up,
  period,
  icon,
}: {
  label: string;
  value: string;
  unit?: string;
  trend?: string;
  up?: boolean;
  period: string;
  icon: ReactNode;
}) {
  return (
    <article className="metric-card" aria-label={`${label}: ${value}${unit ?? ""}`}>
      <div className="metric-top">
        <span>{label}</span>
        <span className="metric-icon" aria-hidden="true">
          {icon}
        </span>
      </div>
      <div className="metric-value">
        {value}
        {unit && <span className="metric-unit">{unit}</span>}
      </div>
      <div className="metric-foot">
        {trend && (
          <span className="trend positive">
            {up ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />} {trend}
          </span>
        )}
        <span>{period}</span>
      </div>
    </article>
  );
}

function ActivityRow({ icon, title, detail, time }: { icon: ReactNode; title: string; detail: string; time: string }) {
  return (
    <li className="activity-row">
      <span className="activity-symbol" aria-hidden="true">
        {icon}
      </span>
      <div className="activity-description">
        <strong>{title}</strong>
        <span>{detail}</span>
      </div>
      <time>{time}</time>
    </li>
  );
}
