import {
  Box,
  ChevronsLeft,
  ChevronsRight,
  Code2,
  ExternalLink,
  KeyRound,
  LayoutDashboard,
  Link2,
  MonitorSmartphone,
  ScrollText,
  Settings2,
  ShieldCheck,
  Users,
  Webhook,
  type LucideIcon,
} from "lucide-react";
import { IconButton } from "@/components/ui";
import { ProfileMenu } from "./ProfileMenu";

export type Page =
  | "Overview"
  | "Clients"
  | "Users"
  | "Audit log"
  | "Roles"
  | "Sessions"
  | "Identity providers"
  | "Webhooks"
  | "API keys"
  | "Settings"
  | "Documentation";

type NavEntry = { page: Page; icon: LucideIcon; external?: boolean };
type NavSection = { label: string; description: string; items: NavEntry[] };

const sections: NavSection[] = [
  {
    label: "Realm",
    description: "Users, clients, and sign-in activity",
    items: [
      { page: "Overview", icon: LayoutDashboard },
      { page: "Clients", icon: Box },
      { page: "Users", icon: Users },
      { page: "Audit log", icon: ScrollText },
    ],
  },
  {
    label: "Access",
    description: "Who can do what, and where",
    items: [
      { page: "Roles", icon: ShieldCheck },
      { page: "Sessions", icon: MonitorSmartphone },
    ],
  },
  {
    label: "Connect",
    description: "Sign in with other providers",
    items: [{ page: "Identity providers", icon: Link2 }],
  },
  {
    label: "Developers",
    description: "Integrate and automate",
    items: [
      { page: "Webhooks", icon: Webhook },
      { page: "API keys", icon: KeyRound },
      { page: "Documentation", icon: Code2, external: true },
    ],
  },
  { label: "Manage", description: "Realm configuration and branding", items: [{ page: "Settings", icon: Settings2 }] },
];

function NavItem({
  entry,
  selected,
  count,
  onSelect,
}: {
  entry: NavEntry;
  selected: boolean;
  count?: number;
  onSelect: (page: Page) => void;
}) {
  const Icon = entry.icon;
  return (
    <button
      className={`nav-item${selected ? " selected" : ""}`}
      onClick={() => onSelect(entry.page)}
      aria-current={selected ? "page" : undefined}
      title={entry.page}
    >
      <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
      <span className="nav-label-text">{entry.page}</span>
      {count !== undefined && <span className="nav-count">{count}</span>}
      {entry.external && <ExternalLink className="external-icon" size={13} aria-hidden="true" />}
    </button>
  );
}

export function Sidebar({
  admin,
  active,
  collapsed,
  clientCount,
  onSignOut,
  onToggle,
  onNavigate,
}: {
  admin: { name: string; email: string; initials: string };
  active: Page;
  collapsed: boolean;
  clientCount?: number;
  onSignOut: () => void;
  onToggle: () => void;
  onNavigate: (page: Page) => void;
}) {
  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";

  return (
    <aside className="sidebar" aria-label="Realm navigation">
      <div className="brand-row">
        <a
          className="brand"
          href="/"
          onClick={(event) => {
            event.preventDefault();
            onNavigate("Overview");
          }}
          aria-label="Authflared overview"
        >
          <span className="brand-mark-frame" aria-hidden="true">
            <img className="brand-mark" src="/assets/authflared-logo.png" alt="" />
          </span>
          <span className="brand-name">Authflared</span>
        </a>
      </div>
      <div id="sidebar-body" className="sidebar-body">
        <nav className="primary-nav" aria-label="Main navigation">
          {sections.map((section) => (
            <section className="sidebar-section" key={section.label}>
              <div className="nav-label">{section.label}</div>
              <p className="nav-description">{section.description}</p>
              <div className="nav-list">
                {section.items.map((entry) => (
                  <NavItem
                    key={entry.page}
                    entry={entry}
                    selected={active === entry.page}
                    count={entry.page === "Clients" ? clientCount : undefined}
                    onSelect={onNavigate}
                  />
                ))}
              </div>
            </section>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <ProfileMenu
            name={admin.name}
            email={admin.email}
            initials={admin.initials}
            onAccount={() => onNavigate("Settings")}
            onSignOut={onSignOut}
          />
        </div>
      </div>
      <div className="sidebar-footer">
        <IconButton
          label={toggleLabel}
          className="sidebar-toggle"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-controls="sidebar-body"
        >
          {collapsed ? <ChevronsRight size={17} /> : <ChevronsLeft size={17} />}
        </IconButton>
      </div>
    </aside>
  );
}
