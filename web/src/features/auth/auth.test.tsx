import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthGate } from "./AuthGate";
import { getAccessToken, navigation, signOut } from "./auth";

const ORIGIN = window.location.origin;
const ISSUER = `${ORIGIN}/realms/master`;

const tokens = (overrides: object = {}) =>
  Response.json({
    access_token: "access-1",
    token_type: "Bearer",
    expires_in: 900,
    refresh_token: "refresh-1",
    ...overrides,
  });
const sha256Url = async (value: string) =>
  btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

let to: ReturnType<typeof vi.spyOn>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  to = vi.spyOn(navigation, "to").mockImplementation(() => {});
  fetchMock = vi.fn(async () => tokens());
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  signOut();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

const renderGate = () =>
  render(
    <AuthGate>
      <p>The console</p>
    </AuthGate>,
  );
const tokenCalls = () =>
  fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), body: new URLSearchParams(String(init?.body)) }));

it("sends a visitor with no session to the hosted sign-in page with PKCE and state", async () => {
  renderGate();
  expect(screen.getByRole("heading", { name: "Signing you in…" })).toBeInTheDocument();
  expect(document.querySelector(".spinner")).not.toBeNull();
  await waitFor(() => expect(to).toHaveBeenCalledTimes(1));
  const url = new URL(to.mock.calls[0][0] as string);
  expect(url.origin + url.pathname).toBe(`${ISSUER}/oauth/authorize`);
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    response_type: "code",
    client_id: "admin-console",
    redirect_uri: `${ORIGIN}/admin/callback`,
    code_challenge_method: "S256",
  });
  expect(url.searchParams.get("code_challenge")).toBe(await sha256Url(sessionStorage.getItem("authflared:verifier")!));
  expect(url.searchParams.get("state")).toBe(sessionStorage.getItem("authflared:state"));
  expect(url.searchParams.get("state")!.length).toBeGreaterThanOrEqual(24);
  expect(screen.queryByText("The console")).not.toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("finishes sign-in on the callback: checks state, redeems the code with the verifier, and shows the console", async () => {
  sessionStorage.setItem("authflared:state", "the-state");
  sessionStorage.setItem("authflared:verifier", "the-verifier");
  window.history.replaceState({}, "", `/admin/callback?code=abc&state=the-state&iss=${encodeURIComponent(ISSUER)}`);
  renderGate();
  expect(await screen.findByText("The console")).toBeInTheDocument();
  const [call] = tokenCalls();
  expect(call.url).toBe(`${ISSUER}/oauth/token`);
  expect(Object.fromEntries(call.body)).toEqual({
    client_id: "admin-console",
    grant_type: "authorization_code",
    code: "abc",
    redirect_uri: `${ORIGIN}/admin/callback`,
    code_verifier: "the-verifier",
  });
  // The spent code leaves the address bar, and the one-time values are gone. Only the refresh token is kept.
  expect(window.location.pathname + window.location.search).toBe("/");
  expect(sessionStorage.getItem("authflared:state")).toBeNull();
  expect(sessionStorage.getItem("authflared:verifier")).toBeNull();
  expect(sessionStorage.getItem("authflared:refresh")).toBe("refresh-1");
  expect(await getAccessToken()).toBe("access-1");
  expect(to).not.toHaveBeenCalled();
});

it.each([
  ["a different state", `code=abc&state=other&iss=${encodeURIComponent(ISSUER)}`],
  ["no state", `code=abc&iss=${encodeURIComponent(ISSUER)}`],
  ["a different issuer", `code=abc&state=the-state&iss=${encodeURIComponent("https://evil.example/realms/master")}`],
  ["no issuer", "code=abc&state=the-state"],
  ["no code", `state=the-state&iss=${encodeURIComponent(ISSUER)}`],
  ["an error from the server", `error=access_denied&state=the-state&iss=${encodeURIComponent(ISSUER)}`],
])("refuses a callback with %s, without contacting the token endpoint", async (_name, query) => {
  sessionStorage.setItem("authflared:state", "the-state");
  sessionStorage.setItem("authflared:verifier", "the-verifier");
  window.history.replaceState({}, "", `/admin/callback?${query}`);
  renderGate();
  expect(await screen.findByRole("heading", { name: "Couldn't sign you in" })).toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(screen.queryByText("The console")).not.toBeInTheDocument();
  expect(sessionStorage.getItem("authflared:refresh")).toBeNull();
});

it("refuses a callback that arrives with no sign-in in progress", async () => {
  window.history.replaceState({}, "", `/admin/callback?code=abc&state=forged&iss=${encodeURIComponent(ISSUER)}`);
  renderGate();
  expect(await screen.findByRole("heading", { name: "Couldn't sign you in" })).toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("shows an error, not the console, when the token exchange fails", async () => {
  fetchMock.mockResolvedValue(Response.json({ error: "invalid_grant" }, { status: 400 }));
  sessionStorage.setItem("authflared:state", "the-state");
  sessionStorage.setItem("authflared:verifier", "the-verifier");
  window.history.replaceState({}, "", `/admin/callback?code=abc&state=the-state&iss=${encodeURIComponent(ISSUER)}`);
  renderGate();
  expect(await screen.findByRole("heading", { name: "Couldn't sign you in" })).toBeInTheDocument();
  expect(screen.queryByText("The console")).not.toBeInTheDocument();
});

it("stays signed in after a reload by using the refresh token, and keeps the rotated one", async () => {
  sessionStorage.setItem("authflared:refresh", "refresh-0");
  fetchMock.mockResolvedValue(tokens({ access_token: "access-2", refresh_token: "refresh-2" }));
  renderGate();
  expect(await screen.findByText("The console")).toBeInTheDocument();
  expect(Object.fromEntries(tokenCalls()[0].body)).toEqual({
    client_id: "admin-console",
    grant_type: "refresh_token",
    refresh_token: "refresh-0",
  });
  expect(sessionStorage.getItem("authflared:refresh")).toBe("refresh-2");
  expect(to).not.toHaveBeenCalled();
});

it("sends the visitor to sign in again when the refresh token is rejected", async () => {
  sessionStorage.setItem("authflared:refresh", "revoked");
  fetchMock.mockResolvedValue(Response.json({ error: "invalid_grant" }, { status: 400 }));
  renderGate();
  await waitFor(() => expect(to).toHaveBeenCalledTimes(1));
  expect(sessionStorage.getItem("authflared:refresh")).toBeNull();
  expect(screen.queryByText("The console")).not.toBeInTheDocument();
});

it("shares one refresh between simultaneous requests, since a rotated token can be used only once", async () => {
  sessionStorage.setItem("authflared:refresh", "refresh-0");
  const [a, b, c] = await Promise.all([getAccessToken(), getAccessToken(), getAccessToken()]);
  expect([a, b, c]).toEqual(["access-1", "access-1", "access-1"]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("logs out: revokes the current refresh token on the server and forgets the session here", async () => {
  sessionStorage.setItem("authflared:refresh", "refresh-0");
  expect(await getAccessToken()).toBe("access-1"); // the refresh rotates the stored token to refresh-1
  fetchMock.mockClear();
  signOut();
  expect(sessionStorage.getItem("authflared:refresh")).toBeNull();
  const [revoke, logout] = tokenCalls();
  expect(revoke.url).toBe(`${ISSUER}/oauth/revoke`);
  expect(Object.fromEntries(revoke.body)).toEqual({ client_id: "admin-console", token: "refresh-1" });
  // It also ends the single sign-on session, or "Sign in" would pass straight through the hosted page.
  expect(logout.url).toBe(`${ISSUER}/oauth/logout`);
  expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: "POST", credentials: "same-origin" });
  fetchMock.mockClear();
  expect(await getAccessToken()).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("signs out locally even when the server cannot be reached, and with nothing to revoke", async () => {
  sessionStorage.setItem("authflared:refresh", "refresh-0");
  fetchMock.mockRejectedValue(new TypeError("offline"));
  expect(() => signOut()).not.toThrow();
  expect(sessionStorage.getItem("authflared:refresh")).toBeNull();
  fetchMock.mockClear();
  signOut();
  // Nothing to revoke, but the single sign-on session still has to end.
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toBe(`${ISSUER}/oauth/logout`);
});
