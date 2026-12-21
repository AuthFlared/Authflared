// Signs the administrator in to the console with Authflared itself: the OAuth 2.0 authorization code flow with PKCE
// against the `master` realm, as the public `admin-console` client. The access token lives in memory only. The
// refresh token is kept in sessionStorage, so a reload in the same tab stays signed in and closing the tab does not.

const REALM = "master";
const CLIENT_ID = "admin-console";
const SCOPE = "openid profile email";
export const CALLBACK_PATH = "/admin/callback";

const KEYS = { refresh: "authflared:refresh", state: "authflared:state", verifier: "authflared:verifier" } as const;
// Refresh this long before the token expires so a request does not leave with one about to lapse.
const SKEW_MS = 30_000;

type TokenResponse = { access_token: string; expires_in: number; refresh_token?: string };

let accessToken: { value: string; expiresAt: number } | null = null;

const storage = {
  get: (key: string) => {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set: (key: string, value: string) => {
    try {
      sessionStorage.setItem(key, value);
    } catch {
      /* storage blocked: sign-in lasts until reload */
    }
  },
  remove: (key: string) => {
    try {
      sessionStorage.removeItem(key);
    } catch {
      /* nothing to clear */
    }
  },
};

const redirectUri = () => `${window.location.origin}${CALLBACK_PATH}`;
const issuer = () => `${window.location.origin}/realms/${REALM}`;

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const randomToken = (bytes: number) => base64Url(crypto.getRandomValues(new Uint8Array(bytes)));

/** Page navigation, as an object so tests can observe it (jsdom cannot navigate). */
export const navigation = { to: (url: string) => window.location.assign(url) };

/** Sends the browser to the hosted sign-in page. Never returns normally: the page is replaced. */
export async function startSignIn(): Promise<void> {
  const verifier = randomToken(48);
  const state = randomToken(24);
  storage.set(KEYS.verifier, verifier);
  storage.set(KEYS.state, state);
  const challenge = base64Url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const url = new URL(`${issuer()}/oauth/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: redirectUri(),
    scope: SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  navigation.to(url.toString());
}

function keep(tokens: TokenResponse) {
  accessToken = { value: tokens.access_token, expiresAt: Date.now() + tokens.expires_in * 1000 };
  // With rotation on, every refresh returns a new refresh token and the old one stops working.
  if (tokens.refresh_token) storage.set(KEYS.refresh, tokens.refresh_token);
}

async function requestTokens(params: Record<string, string>): Promise<TokenResponse | null> {
  try {
    const res = await fetch(`${issuer()}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: CLIENT_ID, ...params }),
    });
    return res.ok ? ((await res.json()) as TokenResponse) : null;
  } catch {
    return null;
  }
}

let callback: Promise<void> | null = null;

/**
 * Finishes sign-in on the callback page: checks `state` and `iss`, then trades the code for tokens. Safe to call twice
 * (React StrictMode does), since a code can be redeemed only once. Throws an Error with a message fit to show.
 */
export function completeSignIn(search: string): Promise<void> {
  callback ??= (async () => {
    const params = new URLSearchParams(search);
    const state = storage.get(KEYS.state);
    const verifier = storage.get(KEYS.verifier);
    // Both are single use: drop them now so a replayed or forged callback finds nothing.
    storage.remove(KEYS.state);
    storage.remove(KEYS.verifier);
    if (params.get("error")) throw new Error("Sign-in was not completed.");
    const code = params.get("code");
    if (!code || !state || !verifier || params.get("state") !== state || params.get("iss") !== issuer())
      throw new Error("This sign-in link is not valid. Please try again.");
    const tokens = await requestTokens({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(),
      code_verifier: verifier,
    });
    if (!tokens) throw new Error("Sign-in could not be completed. Please try again.");
    keep(tokens);
  })().finally(() => {
    setTimeout(() => {
      callback = null;
    }, 0);
  });
  return callback;
}

let refreshing: Promise<boolean> | null = null;

/** Trades the refresh token for a new access token. One call at a time: a second use of a rotated token would revoke the session. */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    const refreshToken = storage.get(KEYS.refresh);
    if (!refreshToken) return false;
    const tokens = await requestTokens({ grant_type: "refresh_token", refresh_token: refreshToken });
    if (!tokens) {
      forget();
      return false;
    }
    keep(tokens);
    return true;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** A usable access token, refreshing first if needed. Null when there is no session. */
export async function getAccessToken(): Promise<string | null> {
  if (accessToken && accessToken.expiresAt - SKEW_MS > Date.now()) return accessToken.value;
  return (await refreshSession()) ? accessToken!.value : null;
}

/** Forgets the session on this device only. */
function forget() {
  accessToken = null;
  storage.remove(KEYS.refresh);
  storage.remove(KEYS.state);
  storage.remove(KEYS.verifier);
}

/**
 * Logs out: tells the server to revoke the sign-in, so the access token stops working at once everywhere, and to end the
 * single sign-on session, or the next "Sign in" would pass straight through the hosted page without asking for a password.
 * Then forgets the session here. The local part never waits on the network, so signing out works offline; the server calls
 * are best effort. The console is served from the identity provider's own origin, so the session cookie goes with the POST.
 */
export function signOut() {
  const refreshToken = storage.get(KEYS.refresh);
  forget();
  const form = { "content-type": "application/x-www-form-urlencoded" };
  if (refreshToken) {
    void fetch(`${issuer()}/oauth/revoke`, {
      method: "POST",
      headers: form,
      keepalive: true,
      body: new URLSearchParams({ client_id: CLIENT_ID, token: refreshToken }),
    }).catch(() => {});
  }
  void fetch(`${issuer()}/oauth/logout`, {
    method: "POST",
    headers: form,
    keepalive: true,
    credentials: "same-origin",
    body: new URLSearchParams(),
  }).catch(() => {});
}
