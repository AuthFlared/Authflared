import { type Realm } from "./realm";

export function RealmAvatar({ realm }: { realm: Realm }) {
  if (realm.logoUrl) {
    return (
      <span className="workspace-avatar realm-logo" aria-hidden="true">
        <img src={realm.logoUrl} alt="" />
      </span>
    );
  }
  return (
    <span className="workspace-avatar" aria-hidden="true" style={realm.color ? { background: realm.color } : undefined}>
      {realm.initial}
    </span>
  );
}
