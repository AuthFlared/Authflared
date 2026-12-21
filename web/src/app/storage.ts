const SIDEBAR_KEY = "authflared:sidebar";
const REALM_KEY = "authflared:realm";

export function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_KEY) === "collapsed";
  } catch {
    return false;
  }
}

export function writeSidebarCollapsed(collapsed: boolean) {
  try {
    window.localStorage.setItem(SIDEBAR_KEY, collapsed ? "collapsed" : "expanded");
  } catch {
    // Storage can be blocked (private mode, disabled site data); the toggle still works for this visit.
  }
}

export const readSelectedRealm = () => {
  try {
    return window.localStorage.getItem(REALM_KEY);
  } catch {
    return null;
  }
};
export const writeSelectedRealm = (name: string) => {
  try {
    window.localStorage.setItem(REALM_KEY, name);
  } catch {
    /* storage can be blocked; the choice then lasts for this visit only */
  }
};
