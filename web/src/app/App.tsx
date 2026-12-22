import { useEffect, useState } from "react";
import { Command, CircleHelp, Search } from "lucide-react";
import { api } from "@/api/client";
import { failure, type ApiResult } from "@/api/result";
import { AuditLogPage } from "@/features/audit-log/AuditLogPage";
import { signOut, startSignIn } from "@/features/auth/auth";
import { useAdmin } from "@/features/auth/useAdmin";
import { ClientsPage } from "@/features/clients/ClientsPage";
import { searchClients, useClientSummary, type Client } from "@/features/clients/useClients";
import { isServiceClient } from "@/features/clients/serviceAccess";
import { DocumentationPage } from "@/features/documentation/DocumentationPage";
import { OverviewPage } from "@/features/overview/OverviewPage";
import { CreateRealmForm } from "@/features/realms/CreateRealmForm";
import { RealmSwitcher } from "@/features/realms/RealmSwitcher";
import { RealmContext, type Realm } from "@/features/realms/realm";
import { useRealms, type UpdateRealmInput } from "@/features/realms/useRealms";
import { IdentityProvidersPage } from "@/features/identity-providers/IdentityProvidersPage";
import { SessionsPage } from "@/features/sessions/SessionsPage";
import { RolesPage } from "@/features/roles/RolesPage";
import { ServiceAccountsPage } from "@/features/service-accounts/ServiceAccountsPage";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { UpdateNotice } from "@/features/updates/UpdateNotice";
import { useVersion } from "@/features/updates/useVersion";
import { UsersPage } from "@/features/users/UsersPage";
import { searchUsers, type User } from "@/features/users/useUsers";
import { Dialog } from "@/components/Dialog";
import { IconButton } from "@/components/ui";
import { Sidebar } from "@/layout/Sidebar";
import { RealmGate, SignedOutPage } from "./Gates";
import { pageFromPath, pagePaths, type Page } from "./routes";
import { readSelectedRealm, readSidebarCollapsed, writeSelectedRealm, writeSidebarCollapsed } from "./storage";

export function App() {
  const [status, setStatus] = useState("checking…");
  const [active, setActive] = useState<Page>(() => pageFromPath(window.location.pathname));
  const [clientHits, setClientHits] = useState<Client[]>([]);
  const [userHits, setUserHits] = useState<User[]>([]);
  const [showCreateRealm, setShowCreateRealm] = useState(false);
  const [globalSearch, setGlobalSearch] = useState("");
  const [pageSearch, setPageSearch] = useState("");
  const [notice, setNotice] = useState("");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);
  const {
    realms,
    error: realmsError,
    reload: reloadRealms,
    create: createRealmApi,
    update: updateRealmApi,
    remove: removeRealmApi,
  } = useRealms();
  const [selectedRealm, setSelectedRealm] = useState(readSelectedRealm);
  // The remembered realm, else the first one. Falls back automatically when the remembered one is deleted.
  const realm = realms?.find((item) => item.id === selectedRealm) ?? realms?.[0] ?? null;
  const [signedIn, setSignedIn] = useState(true);
  const admin = useAdmin();
  const version = useVersion();
  const { summary: clientSummary, refresh: refreshClientSummary } = useClientSummary(realm?.id);

  useEffect(() => {
    api
      .GET("/api/health")
      .then(({ data }) => setStatus(data?.status ?? "unreachable"))
      .catch(() => setStatus("unreachable"));
  }, []);

  useEffect(() => {
    const restorePage = () => setActive(pageFromPath(window.location.pathname));
    const focusSearch = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        document.querySelector<HTMLInputElement>(".global-search-input")?.focus();
      }
    };
    window.addEventListener("popstate", restorePage);
    window.addEventListener("keydown", focusSearch);
    return () => {
      window.removeEventListener("popstate", restorePage);
      window.removeEventListener("keydown", focusSearch);
    };
  }, []);

  const goTo = (page: Page) => {
    if (window.location.pathname !== pagePaths[page]) window.history.pushState({}, "", pagePaths[page]);
    setActive(page);
    setNotice("");
    setPageSearch("");
  };

  const toggleSidebar = () => {
    setSidebarCollapsed((collapsed) => {
      writeSidebarCollapsed(!collapsed);
      return !collapsed;
    });
  };

  // Users and clients live in the API, so look them up (debounced) in the current realm while the search box has text.
  const searchedRealm = realm?.id;
  useEffect(() => {
    const term = globalSearch.trim();
    if (!term || !searchedRealm) {
      setUserHits([]);
      setClientHits([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void searchUsers(searchedRealm, term).then((hits) => {
        if (!cancelled) setUserHits(hits);
      });
      void searchClients(searchedRealm, term).then((hits) => {
        if (!cancelled) setClientHits(hits);
      });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [globalSearch, searchedRealm]);

  const searchResults = globalSearch.trim()
    ? [
        ...clientHits.map((client) => ({
          title: client.name,
          detail: client.clientId,
          page: (isServiceClient(client) ? "Service accounts" : "Clients") as Page,
        })),
        ...userHits.map((user) => ({ title: user.displayName, detail: user.email, page: "Users" as Page })),
      ].slice(0, 6)
    : [];
  const selectSearchResult = (page: Page) => {
    const query = globalSearch;
    goTo(page);
    setPageSearch(query);
    setGlobalSearch("");
  };

  const chooseRealm = (name: string) => {
    setSelectedRealm(name);
    writeSelectedRealm(name);
  };
  const switchRealm = (next: Realm) => {
    chooseRealm(next.id);
    setNotice(`Switched to ${next.id}.`);
  };
  const realmCreated = (created: Realm) => {
    chooseRealm(created.id);
    setActive("Overview");
    setShowCreateRealm(false);
    setNotice(`Realm ${created.id} created.`);
    window.history.pushState({}, "", "/");
  };
  const saveRealm = async (patch: UpdateRealmInput): Promise<ApiResult<Realm>> => {
    if (!realm) return failure(null);
    const result = await updateRealmApi(realm.id, patch);
    if (result.ok) setNotice("Realm saved.");
    return result;
  };
  const deleteRealm = async (): Promise<ApiResult<null>> => {
    if (!realm) return failure(null);
    const result = await removeRealmApi(realm.id);
    if (result.ok) setNotice(`Realm ${realm.id} deleted.`);
    return result;
  };

  const healthTone = status === "ok" ? "is-online" : status === "checking…" ? "is-pending" : "";

  return (
    <RealmContext.Provider value={realm}>
      <div className={`app-shell${sidebarCollapsed ? " sidebar-collapsed" : ""}`}>
        <a className="skip-link" href="#main-content">
          Skip to main content
        </a>
        <Sidebar
          admin={admin}
          onSignOut={() => {
            signOut();
            setSignedIn(false);
            setNotice("");
          }}
          active={active}
          collapsed={sidebarCollapsed}
          clientCount={clientSummary?.total}
          onToggle={toggleSidebar}
          onNavigate={goTo}
        />
        <main className="main-content" id="main-content" tabIndex={-1}>
          <header className="topbar">
            <div className="topbar-start">
              {realm && realms ? (
                <RealmSwitcher
                  variant="header"
                  realms={realms}
                  value={realm}
                  onChange={switchRealm}
                  onCreate={() => setShowCreateRealm(true)}
                />
              ) : (
                <span className="realm-skeleton" aria-hidden="true" />
              )}
              <nav className="breadcrumbs" aria-label="Breadcrumb">
                <span className="crumb-slash" aria-hidden="true">
                  /
                </span>
                <strong aria-current="page">{active}</strong>
              </nav>
            </div>
            <div className="topbar-actions">
              <label className="search-button global-search">
                <Search size={15} aria-hidden="true" />
                <input
                  className="global-search-input"
                  aria-label="Search clients, users, and events"
                  placeholder="Search"
                  value={globalSearch}
                  onChange={(event) => setGlobalSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && searchResults[0]) selectSearchResult(searchResults[0].page);
                    if (event.key === "Escape") setGlobalSearch("");
                  }}
                />
                <kbd aria-hidden="true">
                  <Command size={11} /> K
                </kbd>
                {globalSearch && (
                  <div className="global-search-results" role="list" aria-label="Search results">
                    {searchResults.length ? (
                      searchResults.map((result, index) => (
                        <div role="listitem" key={`${result.page}-${result.title}-${index}`}>
                          <button onClick={() => selectSearchResult(result.page)}>
                            <strong>{result.title}</strong>
                            <span>{result.detail}</span>
                            <small>{result.page}</small>
                          </button>
                        </div>
                      ))
                    ) : (
                      <p>No matching clients, users, or events.</p>
                    )}
                  </div>
                )}
              </label>
              <span className="topbar-divider" aria-hidden="true" />
              <IconButton label="Open documentation" onClick={() => goTo("Documentation")}>
                <CircleHelp size={18} />
              </IconButton>
              <span className="topbar-avatar" role="img" aria-label={`Signed in as ${admin.name}`}>
                {admin.initials}
              </span>
            </div>
          </header>
          <div className="page-wrap">
            {signedIn && <UpdateNotice version={version} />}
            {!signedIn ? (
              <SignedOutPage onSignIn={() => void startSignIn()} />
            ) : realm === null ? (
              <RealmGate
                loading={realms === null && !realmsError}
                error={realmsError}
                onRetry={() => void reloadRealms()}
                onCreate={() => setShowCreateRealm(true)}
              />
            ) : (
              <>
                {active === "Overview" && <OverviewPage status={status} goTo={goTo} />}
                {active === "Clients" && (
                  <ClientsPage
                    key={realm.id}
                    summary={clientSummary}
                    onChanged={() => void refreshClientSummary()}
                    initialQuery={pageSearch}
                    onNotice={setNotice}
                  />
                )}
                {active === "Service accounts" && (
                  <ServiceAccountsPage key={realm.id} initialQuery={pageSearch} onNotice={setNotice} />
                )}
                {active === "Users" && <UsersPage key={realm.id} initialQuery={pageSearch} onNotice={setNotice} />}
                {active === "Audit log" && <AuditLogPage key={realm.id} initialQuery={pageSearch} />}
                {active === "Settings" && (
                  <SettingsPage key={realm.id} onUpdateRealm={saveRealm} onDeleteRealm={deleteRealm} />
                )}
                {active === "Roles" && <RolesPage onNotice={setNotice} />}
                {active === "Sessions" && <SessionsPage onNotice={setNotice} />}
                {active === "Identity providers" && <IdentityProvidersPage onNotice={setNotice} />}
                {active === "Documentation" && <DocumentationPage goTo={goTo} />}
              </>
            )}
            {notice && (
              <p className="toast" role="status" aria-live="polite">
                {notice}
              </p>
            )}
            <footer className="page-footer">
              <span>
                <span className={`footer-status-dot ${healthTone}`} aria-hidden="true" />
                <span>API status: {status}</span>
              </span>
              {version && <span>Version {version.version}</span>}
              {realm && (
                <span>
                  Realm <strong>{realm.id}</strong>
                </span>
              )}
            </footer>
          </div>
        </main>
        {showCreateRealm && (
          <Dialog title="Create a realm" size="wide" onClose={() => setShowCreateRealm(false)}>
            <CreateRealmForm
              onCreate={createRealmApi}
              onDone={realmCreated}
              onCancel={() => setShowCreateRealm(false)}
            />
          </Dialog>
        )}
      </div>
    </RealmContext.Provider>
  );
}
