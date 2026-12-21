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

async function openClients() {
  render(<App />);
  await screen.findByRole("button", { name: /acme-production/ });
  const nav = within(screen.getAllByRole("navigation", { name: "Main navigation" })[0]);
  fireEvent.click(nav.getByRole("button", { name: /^Clients/ }));
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

it("labels a client_credentials-only client as a Service and an application as Confidential", async () => {
  stubApi();
  await openClients();
  expect(await screen.findByRole("row", { name: /billing worker/ })).toHaveTextContent("Service");
  expect(screen.getByRole("row", { name: /acme-dashboard/ })).toHaveTextContent("Confidential");
});

it("gives a service client scopes and roles instead of 'who can use'", async () => {
  const { fake, role, service } = stubApi();
  await openClients();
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
});

it("sends only what changed", async () => {
  const { fake } = stubApi();
  await openClients();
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
  await openClients();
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
