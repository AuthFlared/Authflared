import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "@/app/App";
import { createFakeApi, defaultRealms, fakeClient, type ApiRole } from "@/test/fakeApi";

vi.mock("@/features/auth/auth", () => ({
  getAccessToken: vi.fn(async () => null),
  refreshSession: vi.fn(async () => false),
  startSignIn: vi.fn(async () => {}),
  signOut: vi.fn(),
}));

function stubApi() {
  const realms = defaultRealms();
  const realmId = realms[0].id;
  const role: ApiRole = {
    id: crypto.randomUUID(),
    realmId,
    name: "comms-send",
    description: "May send mail",
    createdAt: "2026-10-01T09:00:00.000Z",
    updatedAt: "2026-10-01T09:00:00.000Z",
  };
  const service = fakeClient(realmId, "billing", "billing worker", {
    grantTypes: ["client_credentials"],
    redirectUris: [],
    requirePkce: false,
  });
  const app = fakeClient(realmId, "acme-dashboard-web", "acme-dashboard");
  // An application people sign in to that also calls services as itself.
  const webService = fakeClient(realmId, "reports-web", "reports app", {
    grantTypes: ["authorization_code", "refresh_token", "client_credentials"],
  });
  const fake = createFakeApi(realms, { roles: [role], clients: [service, app, webService] });
  vi.stubGlobal(
    "fetch",
    vi.fn((request: Request) => fake.fetch(request)),
  );
  return { fake, role, service, webService };
}

async function openPage(name: RegExp) {
  render(<App />);
  await screen.findByRole("button", { name: /acme-production/ });
  const nav = within(screen.getAllByRole("navigation", { name: "Main navigation" })[0]);
  fireEvent.click(nav.getByRole("button", { name }));
}
const openClients = () => openPage(/^Clients/);
const openServiceAccounts = () => openPage(/^Service accounts/);

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

it("lists applications, not machines, under Clients", async () => {
  stubApi();
  await openClients();
  expect(await screen.findByRole("row", { name: /acme-dashboard/ })).toHaveTextContent("Confidential");
  expect(screen.queryByRole("row", { name: /billing worker/ })).not.toBeInTheDocument();
});

it("lists machines, not applications, under Service accounts", async () => {
  stubApi();
  await openServiceAccounts();
  expect(await screen.findByRole("row", { name: /billing worker/ })).toBeInTheDocument();
  expect(screen.queryByRole("row", { name: /acme-dashboard|reports app/ })).not.toBeInTheDocument();
  expect(window.location.pathname).toBe("/service-accounts");
});

it("gives a service client scopes and roles instead of 'who can use'", async () => {
  const { fake, role, service } = stubApi();
  await openServiceAccounts();
  const row = await screen.findByRole("row", { name: /billing worker/ });
  expect(within(row).queryByRole("button", { name: /^Who can use / })).not.toBeInTheDocument();
  fireEvent.click(within(row).getByRole("button", { name: "Service access for billing worker" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Service access for billing worker" }));
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Read permissions/ }));
  fireEvent.click(dialog.getByRole("checkbox", { name: /comms-send/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(fake.calls.find((c) => c.method === "PUT" && c.path.endsWith(`/${service.id}/service-scopes`))?.body).toEqual({
    scopes: ["permissions:read"],
  });
  expect(fake.calls.find((c) => c.method === "PUT" && c.path.endsWith(`/${service.id}/service-roles`))?.body).toEqual({
    roleIds: [role.id],
  });
  // Never the sign-in list: that is who may use an application, and would leave the client's own token with no roles.
  expect(fake.calls.some((c) => c.method === "PUT" && c.path.endsWith(`/${service.id}/roles`))).toBe(false);
  expect(fake.serviceRoleIdsOf(service.id)).toEqual([role.id]);
  expect(fake.clientRoleIdsOf(service.id)).toEqual([]);
  // The list shows what it may now do.
  await waitFor(() => expect(screen.getByRole("row", { name: /billing worker/ })).toHaveTextContent("comms-send"));
  expect(screen.getByRole("row", { name: /billing worker/ })).toHaveTextContent("permissions:read");
});

it("sends only what changed", async () => {
  const { fake } = stubApi();
  await openServiceAccounts();
  fireEvent.click(await screen.findByRole("button", { name: "Service access for billing worker" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Service access for billing worker" }));
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Read permissions/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(fake.calls.some((c) => c.method === "PUT" && c.path.endsWith("/service-scopes"))).toBe(true);
  expect(fake.calls.some((c) => c.method === "PUT" && c.path.endsWith("/service-roles"))).toBe(false);
});

it("offers only the scopes that exist in this realm (no admin scope outside master)", async () => {
  stubApi();
  await openServiceAccounts();
  fireEvent.click(await screen.findByRole("button", { name: "Service access for billing worker" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Service access for billing worker" }));
  expect(await dialog.findByRole("checkbox", { name: /Invite users/ })).toBeInTheDocument();
  expect(dialog.queryByRole("checkbox", { name: /Create and manage service clients/ })).not.toBeInTheDocument();
});

it("gives an application that also uses client_credentials both 'who can use' and its own service access", async () => {
  const { fake, webService } = stubApi();
  await openClients();
  const row = await screen.findByRole("row", { name: /reports app/ });
  expect(row).toHaveTextContent("Confidential");
  expect(within(row).getByRole("button", { name: "Who can use reports app" })).toBeInTheDocument();
  fireEvent.click(within(row).getByRole("button", { name: "Service access for reports app" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Service access for reports app" }));
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Read permissions/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(
    fake.calls.find((c) => c.method === "PUT" && c.path.endsWith(`/${webService.id}/service-scopes`))?.body,
  ).toEqual({
    scopes: ["permissions:read"],
  });
});

it("offers no service access to an application without client_credentials", async () => {
  stubApi();
  await openClients();
  const row = await screen.findByRole("row", { name: /acme-dashboard/ });
  expect(within(row).queryByRole("button", { name: /^Service access for / })).not.toBeInTheDocument();
});

it("creates a service account, shows its secret once, and goes on to its access", async () => {
  const { fake } = stubApi();
  await openServiceAccounts();
  fireEvent.click(await screen.findByRole("button", { name: "Create service account" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Create a service account" }));
  fireEvent.change(dialog.getByRole("textbox", { name: "Name" }), { target: { value: "Nightly job" } });
  expect(dialog.getByRole("textbox", { name: "Client ID" })).toHaveValue("nightly-job");
  fireEvent.click(dialog.getByRole("button", { name: "Create service account" }));
  expect(await dialog.findByText(/^afs_/)).toBeInTheDocument();
  expect(fake.calls.find((c) => c.method === "POST" && c.path.endsWith("/clients"))?.body).toEqual({
    clientId: "nightly-job",
    name: "Nightly job",
    type: "confidential",
    grantTypes: ["client_credentials"],
  });
  fireEvent.click(dialog.getByRole("button", { name: "Set access" }));
  expect(await screen.findByRole("dialog", { name: "Service access for Nightly job" })).toBeInTheDocument();
  expect(screen.queryByText(/^afs_/)).not.toBeInTheDocument();
});

it("rotates a service account's secret and shows the new one", async () => {
  stubApi();
  await openServiceAccounts();
  fireEvent.click(await screen.findByRole("button", { name: "Rotate secret for billing worker" }));
  fireEvent.click(await screen.findByRole("button", { name: "Rotate secret" }));
  expect(await screen.findByText(/^afs_/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

it("disables and deletes a service account", async () => {
  const { fake, service } = stubApi();
  await openServiceAccounts();
  fireEvent.click(await screen.findByRole("button", { name: "Disable billing worker" }));
  expect(await screen.findByRole("button", { name: "Enable billing worker" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Delete billing worker" }));
  fireEvent.click(await screen.findByRole("button", { name: "Delete service account" }));
  expect(await screen.findByText("No service accounts in acme-production yet.")).toBeInTheDocument();
  expect(fake.clients.some((client) => client.id === service.id)).toBe(false);
});

it("points someone registering a machine as an application to Service accounts", async () => {
  const { fake } = stubApi();
  await openClients();
  fireEvent.click(await screen.findByRole("button", { name: "Register client" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Register a client" }));
  fireEvent.change(dialog.getByRole("textbox", { name: "Client name" }), { target: { value: "Job" } });
  for (const name of [/^Authorization code/, /^Refresh token/, /^Client credentials/])
    fireEvent.click(dialog.getByRole("checkbox", { name }));
  fireEvent.click(dialog.getByRole("button", { name: "Register client" }));
  expect(await dialog.findByText(/create a service account/)).toBeInTheDocument();
  expect(fake.calls.some((c) => c.method === "POST")).toBe(false);
});
