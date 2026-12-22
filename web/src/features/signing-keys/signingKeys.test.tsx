import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "@/app/App";
import { createFakeApi, defaultRealms } from "@/test/fakeApi";

vi.mock("@/features/auth/auth", () => ({
  getAccessToken: vi.fn(async () => null),
  refreshSession: vi.fn(async () => false),
  startSignIn: vi.fn(async () => {}),
  signOut: vi.fn(),
}));

async function openKeys() {
  const fake = createFakeApi(defaultRealms());
  vi.stubGlobal(
    "fetch",
    vi.fn((request: Request) => fake.fetch(request)),
  );
  window.history.replaceState({}, "", "/settings");
  render(<App />);
  const list = await screen.findByRole("list", { name: "Signing keys" });
  return { fake, items: () => within(list.isConnected ? list : screen.getByRole("list", { name: "Signing keys" })) };
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

it("rotates: the new key waits, and another rotation has to wait too", async () => {
  const { items } = await openKeys();
  expect(items().getByText("Signing")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Rotate key" }));
  expect(await items().findByText("Waiting")).toBeInTheDocument();
  expect(items().getByText(/^Signs until/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Rotate key" })).toBeDisabled();
});

it("replaces the keys only after a confirmation that says what breaks", async () => {
  const { fake } = await openKeys();
  const replaced = () => fake.calls.some((call) => call.path.endsWith("/signing-keys/replace"));
  fireEvent.click(screen.getByRole("button", { name: "Replace now" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/already issued stop working/)).toBeInTheDocument();
  expect(replaced()).toBe(false);
  fireEvent.click(dialog.getByRole("button", { name: "Replace keys now" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(replaced()).toBe(true);
});

it("turns automatic rotation on and off", async () => {
  const { fake } = await openKeys();
  const select = () => screen.getByRole("combobox", { name: "Rotate automatically" });
  expect(select()).toHaveValue("");
  fireEvent.change(select(), { target: { value: "90" } });
  await waitFor(() => expect(select()).toHaveValue("90"));
  fireEvent.change(select(), { target: { value: "" } });
  await waitFor(() => expect(select()).toHaveValue(""));
  expect(fake.calls.filter((call) => call.method === "PATCH").map((call) => call.body)).toEqual([
    { signingKeyRotationDays: 90 },
    { signingKeyRotationDays: null },
  ]);
});
