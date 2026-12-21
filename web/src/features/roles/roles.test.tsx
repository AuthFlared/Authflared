import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "@/app/App";
import { createFakeApi, defaultRealms, type ApiRole } from "@/test/fakeApi";

vi.mock("@/features/auth/auth", () => ({
  getAccessToken: vi.fn(async () => null),
  refreshSession: vi.fn(async () => false),
  startSignIn: vi.fn(async () => {}),
  signOut: vi.fn(),
}));

function stubApi(withRoles = true) {
  const realms = defaultRealms();
  const realmId = realms[0].id;
  const role = (name: string, description: string | null): ApiRole => ({
    id: crypto.randomUUID(),
    realmId,
    name,
    description,
    createdAt: "2026-10-01T09:00:00.000Z",
    updatedAt: "2026-10-01T09:00:00.000Z",
  });
  const roles = withRoles ? [role("hr", "People operations"), role("marketing", null)] : [];
  const fake = createFakeApi(realms, { roles });
  vi.stubGlobal(
    "fetch",
    vi.fn((request: Request) => fake.fetch(request)),
  );
  return { fake, roles };
}

async function open(page: string) {
  render(<App />);
  await screen.findByRole("button", { name: /acme-production/ });
  const nav = within(screen.getAllByRole("navigation", { name: "Main navigation" })[0]);
  // The sidebar adds a count badge to some entries once their numbers load, so match the start of the name.
  fireEvent.click(nav.getByRole("button", { name: new RegExp(`^${page}`) }));
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

it("lists the realm's roles from the API", async () => {
  stubApi();
  await open("Roles");
  expect(await screen.findByRole("row", { name: /hr.*People operations/ })).toBeInTheDocument();
  expect(screen.getByRole("row", { name: /marketing/ })).toBeInTheDocument();
  expect(screen.getByText("Showing 2 of 2 roles")).toBeInTheDocument();
});

it("creates a role, and shows the API's message for a duplicate name", async () => {
  const { fake } = stubApi();
  await open("Roles");
  fireEvent.click(await screen.findByRole("button", { name: "Create role" }));
  const dialog = within(screen.getByRole("dialog", { name: "Create a role" }));
  fireEvent.change(dialog.getByLabelText("Role name"), { target: { value: "hr" } });
  fireEvent.click(dialog.getByRole("button", { name: "Create role" }));
  expect(await dialog.findByText(/already exists/)).toBeInTheDocument();

  fireEvent.change(dialog.getByLabelText("Role name"), { target: { value: "finance" } });
  fireEvent.change(dialog.getByLabelText("Description"), { target: { value: "Money" } });
  fireEvent.click(dialog.getByRole("button", { name: "Create role" }));
  expect(await screen.findByRole("row", { name: /finance.*Money/ })).toBeInTheDocument();
  expect(
    fake.calls.filter((call) => call.method === "POST" && call.path.endsWith("/roles")).at(-1)?.body,
  ).toMatchObject({
    name: "finance",
    description: "Money",
  });
});

it("rejects an invalid role name before calling the API", async () => {
  const { fake } = stubApi(false);
  await open("Roles");
  fireEvent.click(await screen.findByRole("button", { name: "Create role" }));
  const dialog = within(screen.getByRole("dialog", { name: "Create a role" }));
  fireEvent.change(dialog.getByLabelText("Role name"), { target: { value: "Not Valid" } });
  fireEvent.click(dialog.getByRole("button", { name: "Create role" }));
  expect(await dialog.findByText(/Use lowercase letters/)).toBeInTheDocument();
  expect(fake.calls.some((call) => call.method === "POST")).toBe(false);
});

it("does not assign roles from the Users page: people are added to a role only from the Roles page", async () => {
  stubApi();
  await open("Users");
  expect(await screen.findByRole("button", { name: "Edit Mia Chen" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Roles for / })).not.toBeInTheDocument();
});

it("limits a client to a role, and then refuses to delete that role", async () => {
  const { fake, roles } = stubApi();
  await open("Clients");
  const row = await screen.findByRole("row", { name: /acme-dashboard/ });
  const button = within(row).getByRole("button", { name: /^Who can use / });
  fireEvent.click(button);
  const dialog = within(await screen.findByRole("dialog", { name: /^Who can use / }));
  expect(await dialog.findByText(/Tick none to let everyone/)).toBeInTheDocument();
  fireEvent.click(await dialog.findByRole("checkbox", { name: /hr/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  const put = fake.calls.find((call) => call.method === "PUT" && call.path.endsWith("/roles"));
  expect(put?.body).toEqual({ roleIds: [roles[0].id] });

  const nav = within(screen.getAllByRole("navigation", { name: "Main navigation" })[0]);
  fireEvent.click(nav.getByRole("button", { name: /^Roles/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Delete hr" }));
  const confirm = within(screen.getByRole("dialog"));
  fireEvent.click(confirm.getByRole("button", { name: "Delete role" }));
  expect(await confirm.findByText(/still requires this role/)).toBeInTheDocument();
});

it("opens a large manager for a role, with people, permissions and details", async () => {
  stubApi();
  await open("Roles");
  fireEvent.click(await screen.findByRole("button", { name: "Manage hr" }));
  const dialog = await screen.findByRole("dialog", { name: "Manage hr" });
  expect(dialog).toHaveClass("dialog-xl");
  const tabs = within(dialog).getAllByRole("tab");
  expect(tabs.map((tab) => tab.textContent)).toEqual(["People", "Permissions", "Details"]);
  expect(tabs[0]).toHaveAttribute("aria-selected", "true");
});

it("adds and removes people from a role in the manager, saving only what changed", async () => {
  const { fake, roles } = stubApi();
  await open("Roles");
  fireEvent.click(await screen.findByRole("button", { name: "Manage hr" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Manage hr" }));

  // Nobody yet. Tick two people; nothing is saved until Save.
  const mia = await dialog.findByRole("checkbox", { name: /Mia Chen/ });
  fireEvent.click(mia);
  fireEvent.click(dialog.getByRole("checkbox", { name: /Sam Rivera/ }));
  expect(dialog.getByText(/Unsaved: 2 to add, 0 to remove/)).toBeInTheDocument();
  expect(fake.calls.some((call) => call.method === "PUT")).toBe(false);
  fireEvent.click(dialog.getByRole("button", { name: "Save people" }));
  await waitFor(() => expect(fake.calls.filter((call) => call.method === "PUT")).toHaveLength(2));
  const holders = fake.users.filter((user) => fake.roleIdsOf(user.id).includes(roles[0].id)).map((u) => u.displayName);
  expect(holders.sort()).toEqual(["Mia Chen", "Sam Rivera"]);

  // The Members view shows who holds it; unticking one and saving removes only that person.
  fireEvent.click(dialog.getByRole("button", { name: /Members \(2\)/ }));
  const sam = await dialog.findByRole("checkbox", { name: /Sam Rivera/ });
  fireEvent.click(sam);
  expect(dialog.getByText(/Unsaved: 0 to add, 1 to remove/)).toBeInTheDocument();
  fireEvent.click(dialog.getByRole("button", { name: "Save people" }));
  await waitFor(() => expect(fake.calls.filter((call) => call.method === "DELETE")).toHaveLength(1));
  expect(fake.users.filter((user) => fake.roleIdsOf(user.id).includes(roles[0].id)).map((u) => u.displayName)).toEqual([
    "Mia Chen",
  ]);
});

it("discards unsaved people changes", async () => {
  const { fake } = stubApi();
  await open("Roles");
  fireEvent.click(await screen.findByRole("button", { name: "Manage hr" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Manage hr" }));
  const mia = await dialog.findByRole("checkbox", { name: /Mia Chen/ });
  fireEvent.click(mia);
  expect(mia).toBeChecked();
  fireEvent.click(dialog.getByRole("button", { name: "Discard" }));
  expect(mia).not.toBeChecked();
  expect(fake.calls.some((call) => call.method === "PUT")).toBe(false);
});

it("edits what a role may do, validating permissions before saving", async () => {
  const { fake, roles } = stubApi();
  await open("Roles");
  fireEvent.click(await screen.findByRole("button", { name: "Manage hr" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Manage hr" }));
  fireEvent.click(dialog.getByRole("tab", { name: "Permissions" }));

  const input = await dialog.findByRole("textbox", { name: "Permissions" });
  fireEvent.change(input, { target: { value: "Not Valid" } });
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  expect(await dialog.findByText(/Use lowercase letters, numbers and/)).toBeInTheDocument();

  fireEvent.change(input, {
    target: {
      value: "com.example.inspections.read-inspections:all, com.example.inspections.*",
    },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent.click(dialog.getByRole("button", { name: "Save permissions" }));
  await waitFor(() => expect(fake.permissionsOf(roles[0].id)).toHaveLength(2));
  expect(fake.permissionsOf(roles[0].id)).toContain("com.example.inspections.*");
  expect(await dialog.findByText(/2 granted/)).toBeInTheDocument();
});

it("opens the manager on People right after a role is created", async () => {
  stubApi(false);
  await open("Roles");
  fireEvent.click(await screen.findByRole("button", { name: "Create role" }));
  const create = within(screen.getByRole("dialog", { name: "Create a role" }));
  fireEvent.change(create.getByLabelText("Role name"), { target: { value: "finance" } });
  fireEvent.click(create.getByRole("button", { name: "Create role" }));
  const manager = await screen.findByRole("dialog", { name: "Manage finance" });
  expect(within(manager).getByRole("tab", { name: "People" })).toHaveAttribute("aria-selected", "true");
});
