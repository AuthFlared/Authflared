import { useCallback, useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { Button, EmptyState, LoadingState, SearchField, StatusPill, TextButton } from "@/components/ui";
import { useDebounced } from "@/hooks/useDebounced";
import { getUser, listUsersPage, type User } from "@/features/users/useUsers";
import { fetchAllMemberIds, userRoles, type Role } from "./useRoles";

type View = "everyone" | "members";

/**
 * Who holds a role. Tick people (search the whole realm, or look at the current members) and save: only what changed is sent.
 * Changes are staged until Save, so a mis-click costs nothing.
 */
export function RolePeoplePanel({
  realm,
  role,
  onSaved,
}: {
  realm: string;
  role: Role;
  onSaved: (message: string) => void;
}) {
  const [before, setBefore] = useState<Set<string> | null>(null);
  const [staged, setStaged] = useState<Set<string>>(new Set());
  const [view, setView] = useState<View>("everyone");
  const [search, setSearch] = useState("");
  const query = useDebounced(search.trim(), 250);
  const [shown, setShown] = useState<User[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const known = useRef(new Map<string, User>()); // every person seen so far, so members can be named without refetching
  const latest = useRef(0);

  const remember = (users: User[]) => users.forEach((user) => known.current.set(user.id, user));

  const loadMembers = useCallback(async () => {
    const result = await fetchAllMemberIds(realm, role.id);
    if (!result.ok) return setError(result.message);
    const ids = new Set(result.value);
    setBefore(ids);
    setStaged(new Set(ids));
  }, [realm, role.id]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  // The rows on screen: a page of the realm's people, or the staged members (named from what is known, or fetched).
  const loadRows = useCallback(
    async (offset: number) => {
      const request = ++latest.current;
      setLoading(true);
      setError("");
      if (view === "everyone") {
        const result = await listUsersPage(realm, query, offset);
        if (request !== latest.current) return;
        setLoading(false);
        if (!result.ok) return setError(result.message);
        remember(result.value.users);
        setTotal(result.value.total);
        setShown((current) => (offset === 0 ? result.value.users : [...current, ...result.value.users]));
        return;
      }
      const ids = [...staged];
      const missing = ids.filter((id) => !known.current.has(id));
      await Promise.all(
        missing.map(async (id) => {
          const result = await getUser(realm, id);
          if (result.ok) known.current.set(id, result.value);
        }),
      );
      if (request !== latest.current) return;
      setLoading(false);
      const needle = query.toLowerCase();
      const rows = ids
        .map((id) => known.current.get(id))
        .filter((user): user is User => Boolean(user))
        .filter((user) => !needle || `${user.displayName} ${user.email}`.toLowerCase().includes(needle))
        .sort((a, b) => a.displayName.localeCompare(b.displayName));
      setTotal(rows.length);
      setShown(rows);
    },
    // `staged` is read once when the view or search changes: ticking a box must not make the list jump.
    [realm, query, view],
  );

  useEffect(() => {
    setShown([]);
    void loadRows(0);
  }, [loadRows]);

  const toggle = (id: string) =>
    setStaged((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const setAllShown = (on: boolean) =>
    setStaged((current) => {
      const next = new Set(current);
      for (const user of shown) {
        if (on) next.add(user.id);
        else next.delete(user.id);
      }
      return next;
    });

  if (before === null) return <LoadingState>{error || "Loading people…"}</LoadingState>;

  const adding = [...staged].filter((id) => !before.has(id));
  const removing = [...before].filter((id) => !staged.has(id));
  const dirty = adding.length + removing.length > 0;

  const save = async () => {
    setBusy(true);
    setError("");
    for (const id of adding) {
      const result = await userRoles.assign(realm, id, role.id);
      if (!result.ok) {
        setBusy(false);
        setError(result.message);
        return void loadMembers(); // some changes may have gone through: show the truth
      }
    }
    for (const id of removing) {
      const result = await userRoles.unassign(realm, id, role.id);
      if (!result.ok) {
        setBusy(false);
        setError(result.message);
        return void loadMembers();
      }
    }
    setBusy(false);
    setBefore(new Set(staged));
    onSaved(`${role.name}: ${adding.length} added, ${removing.length} removed.`);
  };

  return (
    <div className="tab-panel">
      <div className="panel-toolbar">
        <SearchField
          label="Search people"
          placeholder="Search people by name or email…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div className="segmented" role="group" aria-label="Which people to show">
          <button type="button" aria-pressed={view === "everyone"} onClick={() => setView("everyone")}>
            Everyone
          </button>
          <button type="button" aria-pressed={view === "members"} onClick={() => setView("members")}>
            Members ({staged.size})
          </button>
        </div>
        {shown.length > 0 && (
          <>
            <TextButton onClick={() => setAllShown(true)}>Select all shown</TextButton>
            <TextButton onClick={() => setAllShown(false)}>Clear shown</TextButton>
          </>
        )}
      </div>

      {shown.length > 0 && (
        <ul className="person-list" aria-label="People">
          {shown.map((user) => (
            <li key={user.id}>
              <label className={`person-row${staged.has(user.id) ? " is-checked" : ""}`}>
                <input
                  type="checkbox"
                  checked={staged.has(user.id)}
                  onChange={() => toggle(user.id)}
                  aria-label={`${user.displayName} (${user.email})`}
                />
                <span>
                  <strong>{user.displayName}</strong>
                  <small>{user.email}</small>
                </span>
                {user.status !== "active" && <StatusPill tone="warn">{user.status}</StatusPill>}
              </label>
            </li>
          ))}
        </ul>
      )}
      {loading && shown.length === 0 ? (
        <LoadingState>Loading people…</LoadingState>
      ) : shown.length === 0 ? (
        <EmptyState>
          {view === "members"
            ? query
              ? "No members match that search."
              : `Nobody holds ${role.name} yet. Switch to Everyone and tick some people.`
            : "No people match that search."}
        </EmptyState>
      ) : view === "everyone" && shown.length < total ? (
        <TextButton loading={loading} onClick={() => void loadRows(shown.length)}>
          Load more ({shown.length} of {total})
        </TextButton>
      ) : null}

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="panel-footer">
        <span className="pending-summary" aria-live="polite">
          {dirty
            ? `Unsaved: ${adding.length} to add, ${removing.length} to remove.`
            : `${before.size} ${before.size === 1 ? "person holds" : "people hold"} ${role.name}. Changes apply the next time they sign in or get a token.`}
        </span>
        <div className="dialog-actions" style={{ margin: 0 }}>
          <Button
            variant="secondary"
            type="button"
            disabled={!dirty || busy}
            onClick={() => setStaged(new Set(before))}
          >
            Discard
          </Button>
          <Button type="button" icon={<Check size={15} />} loading={busy} disabled={!dirty} onClick={() => void save()}>
            {busy ? "Saving…" : "Save people"}
          </Button>
        </div>
      </div>
    </div>
  );
}
