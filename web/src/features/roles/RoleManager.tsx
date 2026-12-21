import { useState } from "react";
import { Dialog } from "@/components/Dialog";
import { RoleForm } from "./RoleForm";
import { RolePeoplePanel } from "./RolePeoplePanel";
import { RolePermissionsPanel } from "./RolePermissionsPanel";
import type { ApiResult } from "@/api/result";
import type { Role, UpdateRoleInput } from "./useRoles";

export type RoleTab = "people" | "permissions" | "details";
const TABS: { id: RoleTab; label: string }[] = [
  { id: "people", label: "People" },
  { id: "permissions", label: "Permissions" },
  { id: "details", label: "Details" },
];

/** One place for everything about a role: who holds it, what it may do, and what it is called. */
export function RoleManager({
  realm,
  role,
  initialTab = "people",
  onUpdate,
  onNotice,
  onClose,
}: {
  realm: string;
  role: Role;
  initialTab?: RoleTab;
  onUpdate: (id: string, patch: UpdateRoleInput) => Promise<ApiResult<Role>>;
  onNotice: (message: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<RoleTab>(initialTab);
  return (
    <Dialog title={`Manage ${role.name}`} size="xl" onClose={onClose}>
      <div className="role-manager">
        <div className="tabs" role="tablist" aria-label="Role sections">
          {TABS.map((item) => (
            <button
              key={item.id}
              id={`role-tab-${item.id}`}
              type="button"
              role="tab"
              className="tab"
              aria-selected={tab === item.id}
              aria-controls="role-tab-panel"
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div id="role-tab-panel" role="tabpanel" aria-labelledby={`role-tab-${tab}`}>
          {tab === "people" && <RolePeoplePanel realm={realm} role={role} onSaved={onNotice} />}
          {tab === "permissions" && <RolePermissionsPanel realm={realm} role={role} onSaved={onNotice} />}
          {tab === "details" && (
            <RoleForm
              role={role}
              onSubmit={(values) => onUpdate(role.id, { description: values.description || null })}
              onDone={() => onNotice("Role updated.")}
              onCancel={onClose}
            />
          )}
        </div>
      </div>
    </Dialog>
  );
}
