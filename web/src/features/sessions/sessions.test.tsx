import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "@/app/App";
import { createFakeApi, defaultRealms, type ApiSession } from "@/test/fakeApi";

vi.mock("@/features/auth/auth", () => ({
  getAccessToken: vi.fn(async () => null),
  refreshSession: vi.fn(async () => false),
  startSignIn: vi.fn(async () => {}),
  signOut: vi.fn(),
}));

function stubApi(count = 2) {
  const realms = defaultRealms();
  const session = (n: number): ApiSession => ({
    id: n.toString(16).padStart(64, "0"),
    userId: crypto.randomUUID(),
    email: `person${n}@example.com`,
    displayName: `Person ${n}`,
    mfa: n % 2 === 0,
    startedAt: new Date(Date.now() - n * 60_000).toISOString(),
    lastSeenAt: new Date(Date.now() - n * 30_000).toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  const fake = createFakeApi(realms, { sessions: Array.from({ length: count }, (_, i) => session(i + 1)) });
  vi.stubGlobal(
    "fetch",
    vi.fn((request: Request) => fake.fetch(request)),
  );
  return fake;
}

async function open() {
  render(<App />);
  await screen.findByRole("button", { name: /acme-production/ });
  const nav = within(screen.getAllByRole("navigation", { name: "Main navigation" })[0]);
  fireEvent.click(nav.getByRole("button", { name: "Sessions" }));
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

it("lists the realm's live sessions from the API", async () => {
  stubApi();
  await open();
  expect(await screen.findByRole("row", { name: /Person 1.*person1@example.com/ })).toBeInTheDocument();
  expect(screen.getByText("Showing 2 of 2 sessions")).toBeInTheDocument();
});

it("pages through sessions with Load more", async () => {
  stubApi(30);
  await open();
  expect(await screen.findByText("Showing 25 of 30 sessions")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  expect(await screen.findByText("Showing 30 of 30 sessions")).toBeInTheDocument();
});

it("ends a session after confirmation", async () => {
  const fake = stubApi();
  await open();
  fireEvent.click(await screen.findByRole("button", { name: "End session for person1@example.com" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "End session" }));
  await waitFor(() => expect(screen.queryByRole("row", { name: /person1@example.com/ })).not.toBeInTheDocument());
  expect(fake.calls.some((call) => call.method === "DELETE" && call.path.includes("/sessions/"))).toBe(true);
  expect(fake.sessions).toHaveLength(1);
});

it("shows an empty state when nobody is signed in", async () => {
  stubApi(0);
  await open();
  expect(await screen.findByText(/Nobody is signed in/)).toBeInTheDocument();
});
