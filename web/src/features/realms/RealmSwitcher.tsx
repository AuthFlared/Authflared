import { useCallback, useId, useRef, useState } from "react";
import { Check, ChevronDown, Plus } from "lucide-react";
import { type Realm } from "./realm";
import { RealmAvatar } from "./RealmAvatar";
import { useDismiss } from "@/hooks/useDismiss";

function RealmLabel({ realm }: { realm: Realm }) {
  return (
    <>
      <RealmAvatar realm={realm} />
      <span className="workspace-copy">
        <strong>{realm.id}</strong>
        <small>{realm.label}</small>
      </span>
    </>
  );
}

export function RealmSwitcher({
  realms,
  value,
  onChange,
  onCreate,
  variant = "sidebar",
}: {
  realms: Realm[];
  value: Realm;
  onChange: (realm: Realm) => void;
  onCreate: () => void;
  variant?: "sidebar" | "header";
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, rootRef);

  const choose = (realm: Realm) => {
    onChange(realm);
    setOpen(false);
  };

  return (
    <div className={`realm-switcher realm-switcher-${variant}`} ref={rootRef}>
      <button
        type="button"
        className="workspace-switcher"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={menuId}
        title="Switch realm"
        onClick={() => setOpen((current) => !current)}
      >
        <RealmLabel realm={value} />
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {open && (
        <ul id={menuId} className="realm-menu" role="listbox" aria-label="Realms">
          {realms.map((realm) => (
            <li key={realm.id} role="none">
              <button
                type="button"
                role="option"
                aria-selected={realm.id === value.id}
                className="realm-option"
                onClick={() => choose(realm)}
              >
                <RealmLabel realm={realm} />
                {realm.id === value.id && <Check size={15} aria-hidden="true" />}
              </button>
            </li>
          ))}
          <li role="none" className="realm-menu-footer">
            <button
              type="button"
              className="realm-option realm-create"
              onClick={() => {
                setOpen(false);
                onCreate();
              }}
            >
              <span className="realm-create-icon" aria-hidden="true">
                <Plus size={15} />
              </span>
              <span>Create realm</span>
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}
