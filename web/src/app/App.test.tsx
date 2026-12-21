import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "./App";
import * as auth from "@/features/auth/auth";
import { createFakeApi, defaultRealms, defaultUsers, fakeClient, fakeRealm, fakeUser } from "@/test/fakeApi";

// Sign-in itself is covered in auth.test.tsx; here the app just needs to behave as if an administrator is signed in.
vi.mock("@/features/auth/auth", () => ({
  getAccessToken: vi.fn(async () => null),
  refreshSession: vi.fn(async () => false),
  startSignIn: vi.fn(async () => {}),
  signOut: vi.fn(),
}));

// The app talks to the API through the generated client, so tests run it against an in-memory fake of the Worker.
function stubApi(...args: Parameters<typeof createFakeApi>) {
  const fake = createFakeApi(...args);
  vi.stubGlobal(
    "fetch",
    vi.fn((request: Request) => fake.fetch(request)),
  );
  return fake;
}

// Renders the app and waits for the realm list to load from the (fake) API.
async function renderApp() {
  const view = render(<App />);
  await screen.findByRole("button", { name: /acme-production/ });
  return view;
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

it("shows API status from /api/health", async () => {
  stubApi();
  await renderApp();
  expect(await screen.findByText(/API status: ok/)).toBeInTheDocument();
});

it("renders a distinct screen for each navigation section", async () => {
  stubApi();
  await renderApp();
  const mainNavigation = within(screen.getAllByRole("navigation", { name: "Main navigation" })[0]);

  fireEvent.click(mainNavigation.getByRole("button", { name: /Clients/ }));
  expect(window.location.pathname).toBe("/clients");
  expect(screen.getByRole("heading", { level: 1, name: "Clients" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Registered clients" })).toBeInTheDocument();

  fireEvent.click(mainNavigation.getByRole("button", { name: "Users" }));
  expect(screen.getByRole("heading", { level: 1, name: "Users" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Realm identities" })).toBeInTheDocument();

  fireEvent.click(mainNavigation.getByRole("button", { name: "Audit log" }));
  expect(window.location.pathname).toBe("/audit-log");
  expect(screen.getByRole("heading", { level: 1, name: "Audit log" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Event log" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  expect(screen.getByRole("heading", { level: 1, name: "Realm settings" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Documentation" }));
  expect(screen.getByRole("heading", { level: 1, name: "Documentation" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Connect an application to your realm" })).toBeInTheDocument();
});

it("registers a client through the API and shows its secret once", async () => {
  const fake = stubApi();
  await renderApp();
  const mainNavigation = within(screen.getAllByRole("navigation", { name: "Main navigation" })[0]);
  fireEvent.click(mainNavigation.getByRole("button", { name: /Clients/ }));
  fireEvent.click(screen.getByRole("button", { name: "Register client" }));
  const dialog = within(screen.getByRole("dialog", { name: "Register a client" }));
  fireEvent.change(dialog.getByLabelText("Client name"), { target: { value: "my-new-app" } });
  fireEvent.change(dialog.getByLabelText("Redirect URIs"), {
    target: { value: "https://my-new-app.example.com/callback" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent.click(dialog.getByRole("button", { name: "Register client" }));
  expect(await dialog.findByText("Client secret")).toBeInTheDocument();
  expect(dialog.getByText(/^afs_/)).toBeInTheDocument();
  fireEvent.click(dialog.getByRole("button", { name: "Done" }));
  expect(await screen.findByRole("row", { name: /my-new-app/ })).toBeInTheDocument();
  expect(fake.calls.find((call) => call.method === "POST" && call.path.endsWith("/clients"))).toMatchObject({
    path: "/api/realms/acme-production/clients",
    body: {
      clientId: "my-new-app",
      name: "my-new-app",
      protocol: "oidc",
      type: "confidential",
      redirectUris: ["https://my-new-app.example.com/callback"],
      grantTypes: ["authorization_code", "refresh_token"],
      requirePkce: true,
    },
  });
});

it("collapses and expands the sidebar, remembering the choice", async () => {
  stubApi();
  window.localStorage.removeItem("authflared:sidebar");
  const { container } = await renderApp();
  const shell = container.querySelector(".app-shell");
  expect(shell).not.toHaveClass("sidebar-collapsed");

  fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  expect(shell).toHaveClass("sidebar-collapsed");
  expect(screen.getByRole("button", { name: "Expand sidebar" })).toHaveAttribute("aria-expanded", "false");
  expect(window.localStorage.getItem("authflared:sidebar")).toBe("collapsed");

  fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
  expect(shell).not.toHaveClass("sidebar-collapsed");
  expect(window.localStorage.getItem("authflared:sidebar")).toBe("expanded");
});

it("restores a collapsed sidebar from storage on load", async () => {
  stubApi();
  window.localStorage.setItem("authflared:sidebar", "collapsed");
  const { container } = await renderApp();
  expect(container.querySelector(".app-shell")).toHaveClass("sidebar-collapsed");
  window.localStorage.removeItem("authflared:sidebar");
});

it("keeps counts in the summaries consistent with the rows shown", async () => {
  stubApi();
  await renderApp();
  const mainNavigation = within(screen.getAllByRole("navigation", { name: "Main navigation" })[0]);
  fireEvent.click(mainNavigation.getByRole("button", { name: "Users" }));
  expect(await screen.findByText("Showing 4 of 4 users")).toBeInTheDocument();
  fireEvent.click(mainNavigation.getByRole("button", { name: "Audit log" }));
  expect(await screen.findByText("Showing 3 of 3 events")).toBeInTheDocument();
  // The 24-hour summary above the table agrees with the rows below it.
  expect(
    await within(screen.getByRole("region", { name: "Audit summary, last 24 hours" })).findByText("1"),
  ).toBeInTheDocument();
});

it("switches realm from the realm switcher and updates the page", async () => {
  stubApi();
  await renderApp();

  fireEvent.click(screen.getByRole("button", { name: /acme-production/ }));
  fireEvent.click(screen.getByRole("option", { name: /acme-staging/ }));

  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /acme-staging/ })).toBeInTheDocument();
  expect(await screen.findByText(/API status: ok/)).toBeInTheDocument();
  expect(document.querySelector(".page-footer")).toHaveTextContent("Realm acme-staging");
});

it("closes the realm menu on Escape", async () => {
  stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: /acme-production/ }));
  expect(screen.getByRole("listbox")).toBeInTheDocument();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
});

it("finds clients, users, and events from the global search", async () => {
  stubApi();
  await renderApp();
  const search = screen.getByRole("textbox", { name: "Search clients, users, and events" });
  fireEvent.change(search, { target: { value: "mia" } });
  // Users come from the API (debounced), so wait for them to appear in the results.
  await waitFor(() => expect(screen.getByRole("list", { name: "Search results" })).toHaveTextContent("Mia Chen"));
  fireEvent.click(screen.getByRole("button", { name: /Mia Chen/ }));
  expect(screen.getByRole("heading", { level: 1, name: "Users" })).toBeInTheDocument();
});

it("creates a realm through the API and switches to it", async () => {
  const fake = stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: /acme-production/ }));
  fireEvent.click(screen.getByRole("button", { name: "Create realm" }));
  const dialog = within(screen.getByRole("dialog", { name: "Create a realm" }));
  fireEvent.change(dialog.getByLabelText("Realm name"), { target: { value: "Customer Portal" } });
  expect(dialog.getByLabelText("Realm ID")).toHaveValue("customer-portal");
  fireEvent.click(dialog.getByRole("button", { name: "Create realm" }));
  expect(await screen.findByRole("button", { name: /customer-portal/ })).toBeInTheDocument();
  expect(fake.calls).toContainEqual({
    method: "POST",
    path: "/api/realms",
    body: { name: "customer-portal", displayName: "Customer Portal" },
  });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("shows the API's duplicate-name error on the realm ID field", async () => {
  stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: /acme-production/ }));
  fireEvent.click(screen.getByRole("button", { name: "Create realm" }));
  const dialog = within(screen.getByRole("dialog", { name: "Create a realm" }));
  fireEvent.change(dialog.getByLabelText("Realm name"), { target: { value: "acme production" } });
  fireEvent.click(dialog.getByRole("button", { name: "Create realm" }));
  expect(await dialog.findByText(/already exists/)).toBeInTheDocument();
  expect(screen.getByRole("dialog", { name: "Create a realm" })).toBeInTheDocument();
});

it("validates the realm ID before calling the API", async () => {
  const fake = stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: /acme-production/ }));
  fireEvent.click(screen.getByRole("button", { name: "Create realm" }));
  const dialog = within(screen.getByRole("dialog", { name: "Create a realm" }));
  fireEvent.click(dialog.getByRole("button", { name: "Create realm" }));
  expect(dialog.getByText("Enter a realm name.")).toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("Realm name"), { target: { value: "Ab" } });
  fireEvent.click(dialog.getByRole("button", { name: "Create realm" }));
  expect(dialog.getByText(/Use 3 to 63 lowercase letters/)).toBeInTheDocument();
  expect(fake.calls.filter((call) => call.method === "POST")).toHaveLength(0);
});

it("saves realm branding through the API and shows it in the realm switcher", async () => {
  const fake = stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const card = within(screen.getByRole("region", { name: "Realm branding" }));
  fireEvent.change(card.getByLabelText("Display name"), { target: { value: "Acme Core" } });
  fireEvent.click(card.getByRole("button", { name: "Save branding" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /acme-production/ })).toHaveTextContent("Acme Core"));
  expect(fake.calls).toContainEqual({
    method: "PATCH",
    path: "/api/realms/acme-production",
    body: { displayName: "Acme Core", logoUrl: null, accentColor: null, branding: null },
  });
});

it("rejects a logo that is too large", async () => {
  stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const card = within(screen.getByRole("region", { name: "Realm branding" }));
  const big = new File([new Uint8Array(600 * 1024)], "big.png", { type: "image/png" });
  fireEvent.change(card.getByLabelText(/Upload logo|file/i, { selector: "input" }), { target: { files: [big] } });
  expect(card.getByRole("alert")).toHaveTextContent("512 KB");
});

it("shows the signed-in administrator from /api/me", async () => {
  stubApi();
  await renderApp();
  expect(await screen.findByRole("button", { name: /^Jordan Davis/ })).toHaveTextContent("jordan@acme.co");
  expect(screen.getByRole("img", { name: "Signed in as Jordan Davis" })).toHaveTextContent("JD");
});

it("signs out from the profile menu and signs back in", async () => {
  stubApi();
  await renderApp();
  fireEvent.click(await screen.findByRole("button", { name: /^Jordan Davis/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: /Sign out/ }));
  expect(screen.getByRole("heading", { name: "You're signed out" })).toBeInTheDocument();
  expect(auth.signOut).toHaveBeenCalled();
  expect(screen.queryByRole("heading", { level: 1, name: "Realm overview" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(auth.startSignIn).toHaveBeenCalled();
});

it("validates the register client form before calling the API", async () => {
  const fake = stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: /^Clients/ }));
  fireEvent.click(screen.getByRole("button", { name: "Register client" }));
  const dialog = within(screen.getByRole("dialog", { name: "Register a client" }));
  fireEvent.click(dialog.getByRole("button", { name: "Register client" }));
  expect(dialog.getByText("Enter a client name.")).toBeInTheDocument();
  expect(dialog.getByText("Add at least one redirect URI to use the authorization code grant.")).toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("Client name"), { target: { value: "web app" } });
  fireEvent.change(dialog.getByLabelText("Redirect URIs"), { target: { value: "http://example.com/cb" } });
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  expect(
    dialog.getByText("Use https://, http:// for localhost, or an app link like com.example.app:/callback."),
  ).toBeInTheDocument();
  expect(dialog.getByLabelText("Client ID")).toHaveValue("web-app");
  expect(fake.calls.filter((call) => call.method === "POST" && call.path.endsWith("/clients"))).toHaveLength(0);
});

it("shows the API's duplicate client ID error on the Client ID field", async () => {
  stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: /^Clients/ }));
  fireEvent.click(screen.getByRole("button", { name: "Register client" }));
  const dialog = within(screen.getByRole("dialog", { name: "Register a client" }));
  fireEvent.change(dialog.getByLabelText("Client name"), { target: { value: "acme dashboard web" } });
  fireEvent.change(dialog.getByRole("textbox", { name: "Redirect URIs" }), {
    target: { value: "https://a.example.com/cb" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent.click(dialog.getByRole("button", { name: "Register client" }));
  expect(await dialog.findByText(/already exists in this realm/)).toBeInTheDocument();
  expect(screen.getByRole("dialog", { name: "Register a client" })).toBeInTheDocument();
});

it("shows a described section header and a page for each new sidebar section", async () => {
  stubApi();
  await renderApp();
  const nav = within(screen.getByRole("navigation", { name: "Main navigation" }));
  expect(nav.getByText("Who can do what, and where")).toBeInTheDocument();
  expect(nav.getByText("Integrate and automate")).toBeInTheDocument();
  for (const [label, heading] of [
    ["Roles", "Roles"],
    ["Sessions", "Sessions"],
    ["Identity providers", "Identity providers"],
    ["Webhooks", "Webhooks"],
    ["API keys", "API keys"],
  ]) {
    fireEvent.click(nav.getByRole("button", { name: label }));
    expect(screen.getByRole("heading", { level: 1, name: heading })).toBeInTheDocument();
  }
});

it("adds and removes redirect URIs one at a time, and splits pasted lists", async () => {
  stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: /^Clients/ }));
  fireEvent.click(screen.getByRole("button", { name: "Register client" }));
  const dialog = within(screen.getByRole("dialog", { name: "Register a client" }));
  const input = dialog.getByLabelText("Redirect URIs");
  fireEvent.change(input, { target: { value: "https://a.example.com/cb" } });
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.change(dialog.getByRole("textbox", { name: "Redirect URIs" }), {
    target: { value: "https://b.example.com/cb, http://localhost:3000/cb" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  const list = within(dialog.getByRole("list", { name: "Redirect URIs" }));
  expect(list.getAllByRole("listitem")).toHaveLength(3);
  fireEvent.click(list.getByRole("button", { name: "Remove https://b.example.com/cb" }));
  expect(list.getAllByRole("listitem")).toHaveLength(2);
});

it("adds a Google provider and shows the redirect URI to register with it", async () => {
  const fake = stubApi();
  await renderApp();
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", {
      name: "Identity providers",
    }),
  );
  expect(await screen.findByText(/No identity providers in/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Add provider" }));
  const dialog = within(screen.getByRole("dialog", { name: "Add provider" }));
  // Google needs no issuer; Microsoft asks for a tenant; any other OpenID Connect provider asks for its issuer.
  expect(dialog.queryByLabelText("Issuer URL")).not.toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("Provider"), { target: { value: "microsoft" } });
  expect(dialog.getByLabelText("Tenant ID or domain")).toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("Provider"), { target: { value: "oidc" } });
  expect(dialog.getByLabelText("Issuer URL")).toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("Provider"), { target: { value: "google" } });
  fireEvent.click(dialog.getByRole("button", { name: "Add provider" }));
  expect(dialog.getByText("Enter the client ID from the provider.")).toBeInTheDocument();
  expect(dialog.getByText("Enter the client secret from the provider.")).toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("Client ID"), { target: { value: "abc.apps.example.com" } });
  fireEvent.change(dialog.getByLabelText("Client secret"), { target: { value: "s3cret" } });
  fireEvent.click(dialog.getByRole("button", { name: "Add provider" }));
  expect(await dialog.findByText(/Google is connected/)).toBeInTheDocument();
  expect(dialog.getByText(/\/oauth\/idp\/callback$/)).toBeInTheDocument();
  expect(dialog.getByText(/Sign in with Google/)).toBeInTheDocument();
  // The secret went to the API once and is not on screen.
  expect(screen.queryByText("s3cret")).not.toBeInTheDocument();
  expect(fake.providers).toHaveLength(1);
  expect(fake.providers[0]).toMatchObject({ alias: "google", issuer: "https://accounts.google.com" });
  fireEvent.click(dialog.getByRole("button", { name: "Done" }));
  expect(await screen.findByRole("button", { name: "Delete Google" })).toBeInTheDocument();
});

it("requires events for a webhook and shows its signing secret once", async () => {
  stubApi();
  await renderApp();
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Webhooks" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Add endpoint" }));
  const dialog = within(screen.getByRole("dialog", { name: "Add endpoint" }));
  fireEvent.change(dialog.getByLabelText("Endpoint URL"), { target: { value: "http://example.com/hook" } });
  fireEvent.click(dialog.getByRole("button", { name: "Add endpoint" }));
  expect(dialog.getByText(/Enter an https:\/\/ URL/)).toBeInTheDocument();
  expect(dialog.getByText("Choose at least one event.")).toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("Endpoint URL"), { target: { value: "https://example.com/hook" } });
  fireEvent.click(dialog.getByLabelText("user.created"));
  fireEvent.click(dialog.getByRole("button", { name: "Add endpoint" }));
  expect(dialog.getByText("Signing secret")).toBeInTheDocument();
  expect(dialog.getByText(/^whsec_/)).toBeInTheDocument();
});

it("creates an API key with scopes and an IP allowlist, then shows the key once", async () => {
  stubApi();
  await renderApp();
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "API keys" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Create key" }));
  const dialog = within(screen.getByRole("dialog", { name: "Create key" }));
  fireEvent.change(dialog.getByLabelText("Key name"), { target: { value: "Staging deploy" } });
  fireEvent.change(dialog.getByLabelText("IP allowlist"), { target: { value: "not-an-ip" } });
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  expect(dialog.getByText(/Enter an IPv4 address/)).toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("IP allowlist"), { target: { value: "203.0.113.0/24" } });
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent.click(dialog.getByRole("button", { name: "Create key" }));
  expect(dialog.getByText("Choose at least one scope.")).toBeInTheDocument();
  fireEvent.click(dialog.getByLabelText("Read events"));
  fireEvent.click(dialog.getByRole("button", { name: "Create key" }));
  expect(dialog.getByText(/^af_live_/)).toBeInTheDocument();
  fireEvent.click(dialog.getByRole("button", { name: "Done" }));
  expect(screen.getByRole("row", { name: /Staging deploy.*1 scope/ })).toBeInTheDocument();
});

it("loads realms from the API into the switcher", async () => {
  stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: /acme-production/ }));
  const options = within(screen.getByRole("listbox", { name: "Realms" })).getAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual([
    expect.stringContaining("acme-production"),
    expect.stringContaining("acme-staging"),
    expect.stringContaining("acme-sandbox"),
  ]);
});

it("remembers the selected realm", async () => {
  stubApi();
  const first = await renderApp();
  fireEvent.click(screen.getByRole("button", { name: /acme-production/ }));
  fireEvent.click(screen.getByRole("option", { name: /acme-staging/ }));
  first.unmount();
  stubApi();
  render(<App />);
  expect(await screen.findByRole("button", { name: /acme-staging/ })).toBeInTheDocument();
});

it("offers to create the first realm when there are none", async () => {
  const fake = stubApi([]);
  render(<App />);
  expect(await screen.findByRole("heading", { name: "Create your first realm" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Create realm" }));
  const dialog = within(screen.getByRole("dialog", { name: "Create a realm" }));
  fireEvent.change(dialog.getByLabelText("Realm name"), { target: { value: "First realm" } });
  fireEvent.click(dialog.getByRole("button", { name: "Create realm" }));
  expect(await screen.findByRole("button", { name: /first-realm/ })).toBeInTheDocument();
  expect(fake.realms).toHaveLength(1);
  expect(screen.queryByRole("heading", { name: "Create your first realm" })).not.toBeInTheDocument();
});

it("shows an error and retries when realms fail to load", async () => {
  const fake = stubApi(defaultRealms(), { failRealms: "http" });
  render(<App />);
  expect(await screen.findByRole("heading", { name: "Couldn't load realms" })).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("The server had a problem.");
  fake.setFailure(undefined);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("button", { name: /acme-production/ })).toBeInTheDocument();
});

it("explains when the API cannot be reached", async () => {
  stubApi(defaultRealms(), { failRealms: "network" });
  render(<App />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the API");
});

it("saves realm settings with a PATCH and reports the result", async () => {
  const fake = stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const save = screen.getByRole("button", { name: "Save changes" });
  expect(save).toBeDisabled();
  expect(screen.getByRole("switch", { name: "Require multi-factor authentication" })).toBeChecked();
  fireEvent.click(screen.getByRole("switch", { name: "Allow self-service registration" }));
  fireEvent.change(screen.getByLabelText("Session idle timeout"), { target: { value: "3600" } });
  fireEvent.change(screen.getByLabelText("Email provider"), { target: { value: "ses" } });
  fireEvent.change(screen.getByLabelText("AWS region"), { target: { value: "eu-west-1" } });
  fireEvent.change(screen.getByLabelText("From address"), { target: { value: "noreply@acme.co" } });
  fireEvent.click(save);
  expect(await screen.findByText("Settings saved")).toBeInTheDocument();
  expect(fake.calls.find((call) => call.method === "PATCH")?.body).toEqual({
    requireMfa: true,
    allowRegistration: true,
    sessionIdleTimeout: 3600,
    accessTokenTtl: 900,
    emailProvider: "ses",
    emailFrom: "noreply@acme.co",
    emailSettings: { region: "eu-west-1" },
  });
  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
});

it("shows the API's validation message when settings are rejected", async () => {
  stubApi([fakeRealm("acme-production", "Production realm", { sessionMaxLifetime: 1800 })]);
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.change(screen.getByLabelText("Session idle timeout"), { target: { value: "3600" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText(/idle timeout cannot be longer/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
});

it("keeps a non-preset lifetime that was set through the API selectable", async () => {
  stubApi([fakeRealm("acme-production", "Production realm", { sessionIdleTimeout: 2700 })]);
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  expect(screen.getByLabelText("Session idle timeout")).toHaveValue("2700");
  expect(
    within(screen.getByLabelText("Session idle timeout")).getByRole("option", { name: "45 minutes" }),
  ).toBeInTheDocument();
});

it("disables and re-enables a realm from the danger zone", async () => {
  const fake = stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const toggle = screen.getByRole("switch", { name: "Disable realm" });
  expect(toggle).not.toBeChecked();
  fireEvent.click(toggle);
  await waitFor(() => expect(screen.getByRole("switch", { name: "Disable realm" })).toBeChecked());
  expect(fake.realms[0].status).toBe("disabled");
  fireEvent.click(screen.getByRole("switch", { name: "Disable realm" }));
  await waitFor(() => expect(fake.realms[0].status).toBe("active"));
});

it("deletes a realm only after its ID is typed, then falls back to another realm", async () => {
  const fake = stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete realm" }));
  const dialog = within(screen.getByRole("dialog", { name: "Delete acme-production?" }));
  const confirm = dialog.getByRole("button", { name: "Delete realm" });
  expect(confirm).toBeDisabled();
  fireEvent.change(dialog.getByLabelText("Realm ID"), { target: { value: "acme-prod" } });
  expect(confirm).toBeDisabled();
  fireEvent.change(dialog.getByLabelText("Realm ID"), { target: { value: "acme-production" } });
  expect(confirm).toBeEnabled();
  fireEvent.click(confirm);
  expect(await screen.findByRole("button", { name: /acme-staging/ })).toBeInTheDocument();
  expect(fake.realms.map((realm) => realm.name)).toEqual(["acme-staging", "acme-sandbox"]);
  expect(fake.calls).toContainEqual({ method: "DELETE", path: "/api/realms/acme-production", body: undefined });
});

it("returns to the empty state after the last realm is deleted", async () => {
  stubApi([fakeRealm("only-realm", "Only realm")]);
  render(<App />);
  await screen.findByRole("button", { name: /only-realm/ });
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete realm" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Realm ID"), { target: { value: "only-realm" } });
  fireEvent.click(dialog.getByRole("button", { name: "Delete realm" }));
  expect(await screen.findByRole("heading", { name: "Create your first realm" })).toBeInTheDocument();
});

// ---- Users --------------------------------------------------------------------------------------------------

async function openUsers(fake = stubApi()) {
  await renderApp();
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Users" }),
  );
  await screen.findByText(/^Showing \d+ of \d+ users/);
  return fake;
}
const rowOf = (name: string) => screen.getByRole("row", { name: new RegExp(name) });
const usersCalls = (fake: ReturnType<typeof createFakeApi>, method = "GET") =>
  fake.calls.filter((call) => call.method === method && /\/users(\/|$)/.test(call.path));

it("lists the realm's users from the API with real counts", async () => {
  const fake = await openUsers();
  expect(screen.getByText("Mia Chen")).toBeInTheDocument();
  expect(screen.getByText("taylor.kim@acme.co")).toBeInTheDocument();
  const stats = within(screen.getByRole("region", { name: "User summary" }));
  expect(stats.getByText("Total identities").nextSibling).toHaveTextContent("4");
  expect(stats.getByText("Active").nextSibling).toHaveTextContent("3");
  expect(stats.getByText("MFA enrolled").nextSibling).toHaveTextContent("75%");
  expect(fake.calls.some((call) => call.path === "/api/realms/acme-production/users")).toBe(true);
});

it("shows only the selected realm's users, and reloads when the realm changes", async () => {
  const fake = await openUsers();
  expect(screen.queryByText("QA Bot")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /acme-production/ }));
  fireEvent.click(screen.getByRole("option", { name: /acme-staging/ }));
  expect(await screen.findByText("QA Bot")).toBeInTheDocument();
  expect(screen.queryByText("Sam Rivera")).not.toBeInTheDocument();
  expect(screen.getByText("Showing 2 of 2 users")).toBeInTheDocument();
  expect(fake.calls.some((call) => call.path === "/api/realms/acme-staging/users")).toBe(true);
});

it("shows an empty state for a realm with no users", async () => {
  await openUsers();
  fireEvent.click(screen.getByRole("button", { name: /acme-production/ }));
  fireEvent.click(screen.getByRole("option", { name: /acme-sandbox/ }));
  expect(await screen.findByText("No users in acme-sandbox yet.")).toBeInTheDocument();
});

it("searches and filters on the server", async () => {
  const fake = await openUsers();
  fireEvent.change(screen.getByRole("textbox", { name: "Search users" }), { target: { value: "morgan" } });
  await waitFor(() => expect(screen.queryByText("Mia Chen")).not.toBeInTheDocument());
  expect(screen.getByText("Alex Morgan")).toBeInTheDocument();
  expect(screen.getByText("Showing 1 of 1 users")).toBeInTheDocument();
  expect(usersCalls(fake).some((call) => call.path.endsWith("/users"))).toBe(true);

  fireEvent.change(screen.getByRole("textbox", { name: "Search users" }), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Filter users by status"), { target: { value: "Invited" } });
  expect(await screen.findByText("Taylor Kim")).toBeInTheDocument();
  expect(screen.queryByText("Alex Morgan")).not.toBeInTheDocument();
  expect(screen.getByText("Showing 1 of 1 users")).toBeInTheDocument();

  fireEvent.change(screen.getByRole("textbox", { name: "Search users" }), { target: { value: "zzz" } });
  expect(await screen.findByText("No users match your search.")).toBeInTheDocument();
});

it("pages through many users with Load more", async () => {
  const realms = defaultRealms();
  const many = Array.from({ length: 30 }, (_, n) =>
    fakeUser(realms[0].id, `user${String(n).padStart(2, "0")}@acme.co`, `User ${n}`, {
      createdAt: new Date(Date.UTC(2026, 9, 1, 9, n)).toISOString(),
    }),
  );
  stubApi(realms, { users: many });
  await renderApp();
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Users" }),
  );
  expect(await screen.findByText("Showing 25 of 30 users")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  expect(await screen.findByText("Showing 30 of 30 users")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
});

it("validates the add-user form, then invites the user through the API", async () => {
  const fake = await openUsers();
  fireEvent.click(screen.getByRole("button", { name: "Add user" }));
  const dialog = within(screen.getByRole("dialog", { name: "Add a user" }));
  fireEvent.click(dialog.getByRole("button", { name: "Send invitation" }));
  expect(dialog.getByText("Enter an email address.")).toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("Email address"), { target: { value: "not-an-email" } });
  fireEvent.click(dialog.getByRole("button", { name: "Send invitation" }));
  expect(dialog.getByText("Enter a valid email address.")).toBeInTheDocument();
  expect(usersCalls(fake, "POST")).toHaveLength(0);

  fireEvent.change(dialog.getByLabelText("Email address"), { target: { value: "New.Person@Acme.co" } });
  fireEvent.change(dialog.getByLabelText("Display name"), { target: { value: "New Person" } });
  fireEvent.click(dialog.getByRole("button", { name: "Send invitation" }));
  expect(await screen.findByText("Showing 5 of 5 users")).toBeInTheDocument();
  expect(usersCalls(fake, "POST")[0]).toMatchObject({
    path: "/api/realms/acme-production/users",
    body: { email: "New.Person@Acme.co", displayName: "New Person", emailVerified: false },
  });
  expect(screen.getByText("new.person@acme.co")).toBeInTheDocument();
  expect(rowOf("New Person")).toHaveTextContent("Invited");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("shows the API's duplicate-email error on the email field", async () => {
  await openUsers();
  fireEvent.click(screen.getByRole("button", { name: "Add user" }));
  const dialog = within(screen.getByRole("dialog", { name: "Add a user" }));
  fireEvent.change(dialog.getByLabelText("Email address"), { target: { value: "mia.chen@acme.co" } });
  fireEvent.click(dialog.getByRole("button", { name: "Send invitation" }));
  expect(await dialog.findByText(/already exists in this realm/)).toBeInTheDocument();
  expect(screen.getByRole("dialog", { name: "Add a user" })).toBeInTheDocument();
});

it("allows the same email in another realm", async () => {
  await openUsers();
  fireEvent.click(screen.getByRole("button", { name: /acme-production/ }));
  fireEvent.click(screen.getByRole("option", { name: /acme-sandbox/ }));
  await screen.findByText("No users in acme-sandbox yet.");
  fireEvent.click(screen.getByRole("button", { name: "Add user" }));
  const dialog = within(screen.getByRole("dialog", { name: "Add a user" }));
  fireEvent.change(dialog.getByLabelText("Email address"), { target: { value: "mia.chen@acme.co" } });
  fireEvent.click(dialog.getByRole("button", { name: "Send invitation" }));
  expect(await screen.findByText("Showing 1 of 1 users")).toBeInTheDocument();
});

it("edits a user", async () => {
  const fake = await openUsers();
  fireEvent.click(screen.getByRole("button", { name: "Edit Sam Rivera" }));
  const dialog = within(screen.getByRole("dialog", { name: "Edit Sam Rivera" }));
  expect(dialog.getByLabelText("Email address")).toHaveValue("sam.rivera@acme.co");
  fireEvent.change(dialog.getByLabelText("Display name"), { target: { value: "Samantha Rivera" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText("Samantha Rivera")).toBeInTheDocument();
  expect(usersCalls(fake, "PATCH")[0].body).toEqual({
    email: "sam.rivera@acme.co",
    displayName: "Samantha Rivera",
    emailVerified: true,
  });
});

it("changes a user's status from the dropdown (active, invited, disabled)", async () => {
  const fake = await openUsers();
  const status = () => screen.getByRole("combobox", { name: "Status of Sam Rivera" });
  fireEvent.change(status(), { target: { value: "disabled" } });
  await waitFor(() => expect(status()).toHaveValue("disabled"));
  expect(usersCalls(fake, "PATCH")[0].body).toEqual({ status: "disabled" });
  fireEvent.change(status(), { target: { value: "invited" } });
  await waitFor(() => expect(status()).toHaveValue("invited"));
  fireEvent.change(status(), { target: { value: "active" } });
  await waitFor(() => expect(status()).toHaveValue("active"));
  expect(usersCalls(fake, "PATCH").map((c) => c.body)).toEqual([
    { status: "disabled" },
    { status: "invited" },
    { status: "active" },
  ]);
});

it("resets MFA only for users who are enrolled", async () => {
  const fake = await openUsers();
  expect(screen.getByRole("button", { name: "Reset MFA for Sam Rivera" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Reset MFA for Mia Chen" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Reset MFA for Mia Chen" })).toBeDisabled());
  expect(usersCalls(fake, "POST").some((call) => call.path.endsWith("/reset-mfa"))).toBe(true);
  expect(rowOf("Mia Chen")).toHaveTextContent("Not enrolled");
});

it("asks before removing a user, and only removes after confirming", async () => {
  const fake = await openUsers();
  fireEvent.click(screen.getByRole("button", { name: "Remove Sam Rivera" }));
  const dialog = within(screen.getByRole("dialog", { name: "Remove Sam Rivera?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(usersCalls(fake, "DELETE")).toHaveLength(0);
  expect(screen.getByText("Sam Rivera")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Remove Sam Rivera" }));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Remove Sam Rivera?" })).getByRole("button", { name: "Remove user" }),
  );
  await waitFor(() => expect(screen.queryByText("Sam Rivera")).not.toBeInTheDocument());
  expect(usersCalls(fake, "DELETE")).toHaveLength(1);
  expect(screen.getByText("Showing 3 of 3 users")).toBeInTheDocument();
});

it("shows an error with a retry when users fail to load", async () => {
  const fake = stubApi();
  fake.setUserFailure("http");
  await renderApp();
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Users" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("The server had a problem.");
  fake.setUserFailure(undefined);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Mia Chen")).toBeInTheDocument();
});

it("shows the real user count on the Overview", async () => {
  stubApi();
  await renderApp();
  const card = await screen.findByLabelText("Realm users: 4");
  expect(card).toBeInTheDocument();
});

it("never sends a realm id in a user request body", async () => {
  const fake = await openUsers();
  fireEvent.click(screen.getByRole("button", { name: "Add user" }));
  const dialog = within(screen.getByRole("dialog", { name: "Add a user" }));
  fireEvent.change(dialog.getByLabelText("Email address"), { target: { value: "x@acme.co" } });
  fireEvent.click(dialog.getByRole("button", { name: "Send invitation" }));
  await screen.findByText("Showing 5 of 5 users");
  for (const call of fake.calls.filter((entry) => entry.body))
    expect(Object.keys(call.body ?? {})).not.toContain("realmId");
  expect(defaultUsers(defaultRealms()).length).toBe(6);
});

// ---- Clients ------------------------------------------------------------------------------------------------

async function openClients(fake = stubApi()) {
  await renderApp();
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: /^Clients/ }),
  );
  await screen.findByText(/^Showing \d+ of \d+ clients/);
  return fake;
}
const clientCalls = (fake: ReturnType<typeof createFakeApi>, method: string) =>
  fake.calls.filter((call) => call.method === method && /\/clients(\/|$)/.test(call.path));

it("lists the realm's clients from the API with real counts", async () => {
  const fake = await openClients();
  expect(screen.getByText("acme-dashboard")).toBeInTheDocument();
  expect(screen.getByText("Customer dashboard")).toBeInTheDocument();
  expect(screen.getByText("Showing 3 of 3 clients")).toBeInTheDocument();
  const stats = within(screen.getByRole("region", { name: "Client summary" }));
  expect(stats.getByText("Total clients").nextSibling).toHaveTextContent("3");
  expect(stats.getByText("OpenID Connect").nextSibling).toHaveTextContent("2");
  expect(stats.getByText("Confidential").nextSibling).toHaveTextContent("2");
  expect(fake.calls.some((call) => call.path === "/api/realms/acme-production/clients")).toBe(true);
});

it("shows the client count in the sidebar and keeps it current", async () => {
  await openClients();
  const nav = within(screen.getByRole("navigation", { name: "Main navigation" }));
  await waitFor(() => expect(nav.getByRole("button", { name: /^Clients/ })).toHaveTextContent("3"));
  fireEvent.click(screen.getByRole("button", { name: "Delete developer-portal" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete client" }));
  await waitFor(() => expect(nav.getByRole("button", { name: /^Clients/ })).toHaveTextContent("2"));
});

it("shows only the selected realm's clients, and an empty state for a realm with none", async () => {
  await openClients();
  fireEvent.click(screen.getByRole("button", { name: /acme-production/ }));
  fireEvent.click(screen.getByRole("option", { name: /acme-staging/ }));
  expect(await screen.findByText("acme-dashboard (staging)")).toBeInTheDocument();
  expect(screen.queryByText("developer-portal")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /acme-staging/ }));
  fireEvent.click(screen.getByRole("option", { name: /acme-sandbox/ }));
  expect(await screen.findByText("No clients in acme-sandbox yet.")).toBeInTheDocument();
});

it("searches and filters clients on the server", async () => {
  await openClients();
  fireEvent.change(screen.getByRole("textbox", { name: "Search clients" }), { target: { value: "portal" } });
  expect(await screen.findByText("Showing 1 of 1 clients")).toBeInTheDocument();
  expect(screen.getByRole("row", { name: /developer-portal/ })).toBeInTheDocument();
  fireEvent.change(screen.getByRole("textbox", { name: "Search clients" }), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Filter by protocol"), { target: { value: "OAuth 2.0" } });
  expect(await screen.findByText("Showing 1 of 1 clients")).toBeInTheDocument();
  expect(screen.getByText("support-center")).toBeInTheDocument();
  fireEvent.change(screen.getByRole("textbox", { name: "Search clients" }), { target: { value: "zzz" } });
  expect(await screen.findByText("No clients match your search.")).toBeInTheDocument();
});

it("pages through many clients with Load more", async () => {
  const realms = defaultRealms();
  const many = Array.from({ length: 30 }, (_, n) =>
    fakeClient(realms[0].id, `app-${String(n).padStart(2, "0")}`, `App ${n}`, {
      createdAt: new Date(Date.UTC(2026, 9, 1, 9, n)).toISOString(),
    }),
  );
  stubApi(realms, { clients: many });
  await renderApp();
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: /^Clients/ }),
  );
  expect(await screen.findByText("Showing 25 of 30 clients")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  expect(await screen.findByText("Showing 30 of 30 clients")).toBeInTheDocument();
});

it("registers a public client with no secret, forced PKCE, and no client credentials grant", async () => {
  const fake = await openClients();
  fireEvent.click(screen.getByRole("button", { name: "Register client" }));
  const dialog = within(screen.getByRole("dialog", { name: "Register a client" }));
  expect(dialog.getByLabelText(/Client credentials/)).toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("Client name"), { target: { value: "Mobile app" } });
  fireEvent.change(dialog.getByLabelText("Client type"), { target: { value: "public" } });
  expect(dialog.queryByLabelText(/Client credentials/)).not.toBeInTheDocument();
  expect(dialog.getByRole("switch", { name: "Require PKCE" })).toBeChecked();
  fireEvent.click(dialog.getByRole("switch", { name: "Require PKCE" }));
  expect(dialog.getByRole("switch", { name: "Require PKCE" })).toBeChecked();
  fireEvent.change(dialog.getByRole("textbox", { name: "Redirect URIs" }), {
    target: { value: "https://mobile.acme.co/cb" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent.click(dialog.getByRole("button", { name: "Register client" }));
  expect(await dialog.findByText(/Public clients have no secret/)).toBeInTheDocument();
  expect(dialog.queryByText("Client secret")).not.toBeInTheDocument();
  expect(clientCalls(fake, "POST")[0].body).toMatchObject({
    type: "public",
    requirePkce: true,
    grantTypes: ["authorization_code", "refresh_token"],
  });
});

it("enforces the grant type rules in the form", async () => {
  const fake = await openClients();
  fireEvent.click(screen.getByRole("button", { name: "Register client" }));
  const dialog = within(screen.getByRole("dialog", { name: "Register a client" }));
  fireEvent.change(dialog.getByLabelText("Client name"), { target: { value: "Service" } });
  fireEvent.click(dialog.getByLabelText(/Authorization code/));
  fireEvent.click(dialog.getByRole("button", { name: "Register client" }));
  expect(dialog.getByText("The refresh token grant needs the authorization code grant.")).toBeInTheDocument();
  fireEvent.click(dialog.getByLabelText(/Refresh token/));
  fireEvent.click(dialog.getByRole("button", { name: "Register client" }));
  expect(dialog.getByText("Choose at least one grant type.")).toBeInTheDocument();
  fireEvent.click(dialog.getByLabelText(/Client credentials/));
  fireEvent.click(dialog.getByRole("button", { name: "Register client" }));
  expect(await dialog.findByText("Client secret")).toBeInTheDocument();
  expect(clientCalls(fake, "POST")[0].body).toMatchObject({ grantTypes: ["client_credentials"], redirectUris: [] });
});

it("edits a client, but not its ID, protocol, or type", async () => {
  const fake = await openClients();
  fireEvent.click(screen.getByRole("button", { name: "Edit acme-dashboard" }));
  const dialog = within(screen.getByRole("dialog", { name: "Edit acme-dashboard" }));
  expect(dialog.getByLabelText("Client ID")).toBeDisabled();
  expect(dialog.getByLabelText("Protocol")).toBeDisabled();
  expect(dialog.getByLabelText("Client type")).toBeDisabled();
  fireEvent.change(dialog.getByLabelText("Client name"), { target: { value: "Acme dashboard v2" } });
  fireEvent.change(dialog.getByLabelText("Description"), { target: { value: "" } });
  fireEvent.change(dialog.getByRole("textbox", { name: "Redirect URIs" }), {
    target: { value: "https://dashboard.acme.co/cb2" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText("Acme dashboard v2")).toBeInTheDocument();
  expect(clientCalls(fake, "PATCH")[0].body).toEqual({
    name: "Acme dashboard v2",
    description: null,
    redirectUris: ["https://app.acme.co/callback", "https://dashboard.acme.co/cb2"],
    grantTypes: ["authorization_code", "refresh_token"],
    requirePkce: true,
  });
});

it("disables and re-enables a client", async () => {
  const fake = await openClients();
  fireEvent.click(screen.getByRole("button", { name: "Disable support-center" }));
  await waitFor(() => expect(screen.getByRole("row", { name: /support-center/ })).toHaveTextContent("Disabled"));
  expect(clientCalls(fake, "PATCH")[0].body).toEqual({ status: "disabled" });
  fireEvent.click(screen.getByRole("button", { name: "Enable support-center" }));
  await waitFor(() => expect(screen.getByRole("row", { name: /support-center/ })).toHaveTextContent("Enabled"));
});

it("rotates a secret only after confirming, then shows the new secret once", async () => {
  const fake = await openClients();
  expect(screen.queryByRole("button", { name: "Rotate secret for developer-portal" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Rotate secret for acme-dashboard" }));
  const confirm = within(screen.getByRole("dialog", { name: "Rotate secret for acme-dashboard?" }));
  fireEvent.click(confirm.getByRole("button", { name: "Cancel" }));
  expect(clientCalls(fake, "POST").filter((call) => call.path.endsWith("/rotate-secret"))).toHaveLength(0);

  fireEvent.click(screen.getByRole("button", { name: "Rotate secret for acme-dashboard" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Rotate secret" }));
  const reveal = within(await screen.findByRole("dialog", { name: "New client secret" }));
  const secret = reveal.getByText(/^afs_/).textContent!;
  expect(secret).toMatch(/^afs_/);
  fireEvent.click(reveal.getByRole("button", { name: "Done" }));
  expect(screen.queryByText(secret)).not.toBeInTheDocument();
  expect(
    fake.clients.find((client) => client.clientId === "acme-dashboard-web" && client.name === "acme-dashboard")
      ?.secretLast4,
  ).toBe(secret.slice(-4));
});

it("deletes a client only after confirming", async () => {
  const fake = await openClients();
  fireEvent.click(screen.getByRole("button", { name: "Delete support-center" }));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Delete support-center?" })).getByRole("button", { name: "Cancel" }),
  );
  expect(clientCalls(fake, "DELETE")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Delete support-center" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete client" }));
  await waitFor(() => expect(screen.queryByText("support-center")).not.toBeInTheDocument());
  expect(clientCalls(fake, "DELETE")).toHaveLength(1);
  expect(screen.getByText("Showing 2 of 2 clients")).toBeInTheDocument();
});

it("shows an error with a retry when clients fail to load", async () => {
  const fake = stubApi();
  fake.setClientFailure("http");
  await renderApp();
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: /^Clients/ }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("The server had a problem.");
  fake.setClientFailure(undefined);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("acme-dashboard")).toBeInTheDocument();
});

it("lists the realm's newest clients on the Overview", async () => {
  stubApi();
  await renderApp();
  const panel = within(
    await screen.findByRole("heading", { name: "Identity clients" }).then((heading) => heading.closest("section")!),
  );
  expect(await panel.findByText("acme-dashboard")).toBeInTheDocument();
  expect(panel.getByText("developer-portal")).toBeInTheDocument();
  expect(panel.queryByText("acme-dashboard (staging)")).not.toBeInTheDocument();
});

it("finds clients from the global search", async () => {
  stubApi();
  await renderApp();
  fireEvent.change(screen.getByRole("textbox", { name: "Search clients, users, and events" }), {
    target: { value: "support" },
  });
  await waitFor(() => expect(screen.getByRole("list", { name: "Search results" })).toHaveTextContent("support-center"));
});

it("never sends a realm id in a client request body", async () => {
  const fake = await openClients();
  fireEvent.click(screen.getByRole("button", { name: "Register client" }));
  const dialog = within(screen.getByRole("dialog", { name: "Register a client" }));
  fireEvent.change(dialog.getByLabelText("Client name"), { target: { value: "No realm id" } });
  fireEvent.change(dialog.getByRole("textbox", { name: "Redirect URIs" }), {
    target: { value: "https://a.example.com/cb" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent.click(dialog.getByRole("button", { name: "Register client" }));
  await dialog.findByText("Client secret");
  for (const call of fake.calls.filter((entry) => entry.body))
    expect(Object.keys(call.body ?? {})).not.toContain("realmId");
});

// ---- Passwords ----------------------------------------------------------------------------------------------

it("flags users who have no password yet", async () => {
  await openUsers();
  expect(rowOf("Taylor Kim")).toHaveTextContent("No password");
  expect(rowOf("Mia Chen")).not.toHaveTextContent("No password");
});

it("sets a user's password through the API, checking length and confirmation first", async () => {
  const fake = await openUsers();
  fireEvent.click(screen.getByRole("button", { name: "Set password for Taylor Kim" }));
  const dialog = within(screen.getByRole("dialog", { name: "Set password for Taylor Kim" }));
  expect(dialog.getByText(/At least 12 characters/)).toBeInTheDocument();
  fireEvent.click(dialog.getByRole("button", { name: "Set password" }));
  expect(dialog.getByText("Use at least 12 characters.")).toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("New password"), { target: { value: "a-long-enough-password" } });
  fireEvent.change(dialog.getByLabelText("Confirm password"), { target: { value: "something else entirely" } });
  fireEvent.click(dialog.getByRole("button", { name: "Set password" }));
  expect(dialog.getByText("The passwords don't match.")).toBeInTheDocument();
  expect(usersCalls(fake, "POST").filter((call) => call.path.endsWith("/password"))).toHaveLength(0);

  fireEvent.change(dialog.getByLabelText("Confirm password"), { target: { value: "a-long-enough-password" } });
  fireEvent.click(dialog.getByRole("button", { name: "Set password" }));
  await waitFor(() => expect(rowOf("Taylor Kim")).not.toHaveTextContent("No password"));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  const call = usersCalls(fake, "POST").find((entry) => entry.path.endsWith("/password"))!;
  expect(call.path).toMatch(/^\/api\/realms\/acme-production\/users\/[0-9a-f-]+\/password$/);
  expect(call.body).toEqual({ password: "a-long-enough-password" });
});

it("masks the password fields and asks the browser to treat them as new passwords", async () => {
  await openUsers();
  fireEvent.click(screen.getByRole("button", { name: "Set password for Mia Chen" }));
  const dialog = within(screen.getByRole("dialog"));
  for (const label of ["New password", "Confirm password"]) {
    expect(dialog.getByLabelText(label)).toHaveAttribute("type", "password");
    expect(dialog.getByLabelText(label)).toHaveAttribute("autocomplete", "new-password");
  }
});

it("uses the realm's own minimum password length", async () => {
  const realm = fakeRealm("acme-production", "Production realm", { passwordMinLength: 20 });
  stubApi([realm], { users: [fakeUser(realm.id, "mia@acme.co", "Mia Chen")] });
  await renderApp();
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Users" }),
  );
  await screen.findByText("Mia Chen");
  fireEvent.click(screen.getByRole("button", { name: "Set password for Mia Chen" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(/At least 20 characters/)).toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("New password"), { target: { value: "only-nineteen-chars" } });
  fireEvent.change(dialog.getByLabelText("Confirm password"), { target: { value: "only-nineteen-chars" } });
  fireEvent.click(dialog.getByRole("button", { name: "Set password" }));
  expect(dialog.getByText("Use at least 20 characters.")).toBeInTheDocument();
});

it("shows the authorization endpoint in Realm details and after registering a client", async () => {
  stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const endpoint = `${window.location.origin}/realms/acme-production/oauth/authorize`;
  expect(screen.getByText(endpoint)).toBeInTheDocument();

  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: /^Clients/ }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Register client" }));
  const dialog = within(screen.getByRole("dialog", { name: "Register a client" }));
  fireEvent.change(dialog.getByLabelText("Client name"), { target: { value: "Endpoint demo" } });
  fireEvent.change(dialog.getByRole("textbox", { name: "Redirect URIs" }), {
    target: { value: "https://demo.acme.co/cb" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent.click(dialog.getByRole("button", { name: "Register client" }));
  expect(await dialog.findByText("Authorization endpoint")).toBeInTheDocument();
  expect(dialog.getByText(endpoint)).toBeInTheDocument();
});

it("designs the sign-in page from Realm branding: a split layout with a photo, previewed live, saved as the realm's design", async () => {
  const fake = stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const card = within(screen.getByRole("region", { name: "Realm branding" }));
  // No photo fields until an image layout is chosen.
  expect(card.queryByLabelText("Photo URL")).not.toBeInTheDocument();
  fireEvent.click(card.getByRole("radio", { name: /Image right/ }));
  fireEvent.click(card.getByRole("radio", { name: "Dark" }));
  fireEvent.change(card.getByLabelText("Photo URL"), { target: { value: "https://images.example.com/office.jpg" } });
  fireEvent.change(card.getByLabelText("Headline"), { target: { value: "Welcome back" } });
  fireEvent.change(card.getByLabelText("Tagline"), { target: { value: "Your cases, in one place" } });
  // The preview follows the controls before anything is saved.
  const preview = card.getByRole("img", { name: /image on the right, dark mode/ });
  expect(within(preview).getByText("Welcome back")).toBeInTheDocument();
  expect(preview.querySelector("img")).toHaveAttribute("src", "https://images.example.com/office.jpg");
  fireEvent.click(card.getByRole("button", { name: "Save branding" }));
  await waitFor(() => expect(fake.calls.some((call) => call.method === "PATCH")).toBe(true));
  expect(fake.calls.find((call) => call.method === "PATCH")).toEqual({
    method: "PATCH",
    path: "/api/realms/acme-production",
    body: {
      displayName: "Production realm",
      logoUrl: null,
      accentColor: null,
      branding: {
        layout: "split-right",
        mode: "dark",
        heroImageUrl: "https://images.example.com/office.jpg",
        heroHeadline: "Welcome back",
        heroTagline: "Your cases, in one place",
      },
    },
  });
});

it("does not save a realm design with a photo that is not https", async () => {
  const fake = stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const card = within(screen.getByRole("region", { name: "Realm branding" }));
  fireEvent.click(card.getByRole("radio", { name: /Image left/ }));
  fireEvent.change(card.getByLabelText("Photo URL"), { target: { value: "http://images.example.com/a.jpg" } });
  expect(card.getByText("Use an https:// image URL or upload a photo.")).toBeInTheDocument();
  fireEvent.click(card.getByRole("button", { name: "Save branding" }));
  expect(await card.findByText(/Fix the sign-in page design first/)).toBeInTheDocument();
  expect(fake.calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
});

it("uploads a photo and puts its address in the design", async () => {
  const fake = stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const card = within(screen.getByRole("region", { name: "Realm branding" }));
  fireEvent.click(card.getByRole("radio", { name: /Image left/ }));
  const file = new File(["png"], "office.png", { type: "image/png" });
  fireEvent.change(card.getByLabelText(/Upload photo/), { target: { files: [file] } });
  const url = `/realms/acme-production/branding/${"a".repeat(64)}.png`;
  await waitFor(() => expect(card.getByLabelText("Photo URL")).toHaveValue(url));
  expect(card.getByRole("img", { name: /image on the left/ }).querySelector("img")).toHaveAttribute("src", url);
  expect(fake.calls.filter((call) => call.method === "POST").map((call) => call.path)).toEqual([
    "/api/realms/acme-production/branding/images",
  ]);
});

it("does not upload a file that is not a photo", async () => {
  const fake = stubApi();
  await renderApp();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const card = within(screen.getByRole("region", { name: "Realm branding" }));
  fireEvent.click(card.getByRole("radio", { name: /Image left/ }));
  const file = new File(["<svg/>"], "x.svg", { type: "image/svg+xml" });
  fireEvent.change(card.getByLabelText(/Upload photo/), { target: { files: [file] } });
  expect(await card.findByText("Use a PNG, JPEG or WebP image.")).toBeInTheDocument();
  expect(fake.calls.filter((call) => call.method === "POST")).toHaveLength(0);
});

it("lets one client override the realm's design and says what it inherits", async () => {
  const fake = await openClients();
  fireEvent.click(screen.getByRole("button", { name: "Edit acme-dashboard" }));
  const dialog = within(screen.getByRole("dialog", { name: "Edit acme-dashboard" }));
  expect(dialog.getByText("Using the realm's layout.")).toBeInTheDocument();
  fireEvent.click(dialog.getByRole("radio", { name: /Image left/ }));
  fireEvent.change(dialog.getByLabelText("Headline"), { target: { value: "Dashboard" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(clientCalls(fake, "PATCH")).toHaveLength(1));
  expect(clientCalls(fake, "PATCH")[0].body).toMatchObject({
    branding: { layout: "split-left", heroHeadline: "Dashboard" },
  });
});
