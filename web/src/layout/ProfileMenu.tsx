import { useCallback, useId, useRef, useState } from "react";
import { ChevronsUpDown, LogOut, Settings2 } from "lucide-react";
import { useDismiss } from "@/hooks/useDismiss";

export function ProfileMenu({
  name,
  email,
  initials,
  onAccount,
  onSignOut,
}: {
  name: string;
  email: string;
  initials: string;
  onAccount: () => void;
  onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, rootRef);

  return (
    <div className="profile-menu" ref={rootRef}>
      <button
        type="button"
        className="profile-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="profile-avatar" aria-hidden="true">
          {initials}
        </span>
        <span className="profile-copy">
          <strong>{name}</strong>
          <small>{email}</small>
        </span>
        <ChevronsUpDown size={15} aria-hidden="true" />
      </button>
      {open && (
        <div id={menuId} className="profile-popover" role="menu" aria-label="Account">
          <button
            type="button"
            role="menuitem"
            className="profile-menu-item"
            onClick={() => {
              setOpen(false);
              onAccount();
            }}
          >
            <Settings2 size={15} aria-hidden="true" /> Realm settings
          </button>
          <button
            type="button"
            role="menuitem"
            className="profile-menu-item profile-menu-danger"
            onClick={() => {
              setOpen(false);
              onSignOut();
            }}
          >
            <LogOut size={15} aria-hidden="true" /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}
