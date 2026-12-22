import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "@/app/App";
import { createFakeApi, defaultEvents, fakeEvent, type ApiAuditEvent } from "@/test/fakeApi";

// Sign-in is covered in auth.test.tsx; here the app just needs to behave as if an administrator is signed in.
vi.mock("@/features/auth/auth", () => ({
  getAccessToken: vi.fn(async () => null),
  refreshSession: vi.fn(async () => false),
  startSignIn: vi.fn(async () => {}),
  signOut: vi.fn(),
}));

function stubApi(options: Parameters<typeof createFakeApi>[1] = {}) {
  const fake = createFakeApi(undefined, options);
  vi.stubGlobal(
    "fetch",
    vi.fn((request: Request) => fake.fetch(request)),
  );
  return fake;
}

async function openAuditLog() {
  render(<App />);
  await screen.findByRole("button", { name: /acme-production/ });
  fireEvent.click(
    within(screen.getAllByRole("navigation", { name: "Main navigation" })[0]).getByRole("button", {
      name: "Audit log",
    }),
  );
  await screen.findByRole("heading", { level: 1, name: "Audit log" });
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

it("calls a service account a service account, and any other client a client", async () => {
  const created = { type: "client.create", category: "admin" as const, clientId: null, targetType: "client" };
  stubApi({
    events: [
      fakeEvent({ ...created, targetLabel: "deploy-bot", details: { service: true } }),
      fakeEvent({ ...created, targetLabel: "customer-portal" }),
    ],
  });
  await openAuditLog();
  const rows = (await screen.findAllByRole("row")).slice(1);
  expect(within(rows[0]).getByText("Service account created")).toBeInTheDocument();
  expect(within(rows[0]).getByText("service account: deploy-bot")).toBeInTheDocument();
  expect(within(rows[1]).getByText("Client registered")).toBeInTheDocument();
});

it("lists events with what happened, who, the client or target, the IP address and country, and the outcome", async () => {
  stubApi();
  await openAuditLog();
  const rows = (await screen.findAllByRole("row")).slice(1);
  expect(rows).toHaveLength(3);

  const created = within(rows[0]);
  expect(created.getByText("User created")).toBeInTheDocument();
  expect(created.getByText("admin@example.com")).toBeInTheDocument();
  expect(created.getByText("user: taylor.kim@acme.co")).toBeInTheDocument();
  expect(created.getByText("198.51.100.9")).toBeInTheDocument();
  expect(created.getByText("AE")).toBeInTheDocument();

  const failed = within(rows[1]);
  expect(failed.getByText("Sign-in")).toBeInTheDocument();
  expect(failed.getByText("Wrong password")).toBeInTheDocument();
  expect(failed.getByText("sam.rivera@acme.co")).toBeInTheDocument();
  expect(failed.getByText("acme-dashboard-web")).toBeInTheDocument();
  expect(failed.getByText("192.0.2.44")).toBeInTheDocument();
  expect(failed.getByText("Failed")).toBeInTheDocument();

  const ok = within(rows[2]);
  expect(ok.getByText("Success")).toBeInTheDocument();
  expect(ok.getByText("30 min ago")).toBeInTheDocument();
  expect(ok.getByText(/Mozilla\/5\.0/)).toBeInTheDocument();
  expect(screen.getByText("Showing 3 of 3 events")).toBeInTheDocument();
});

it("shows the last 24 hours at the top", async () => {
  stubApi();
  await openAuditLog();
  const stats = within(await screen.findByRole("region", { name: "Audit summary, last 24 hours" }));
  await waitFor(() => expect(stats.getByText("Events, last 24 hours").parentElement).toHaveTextContent("3"));
  expect(stats.getByText("Failed").parentElement).toHaveTextContent("1");
  expect(stats.getByText("IP addresses").parentElement).toHaveTextContent("3");
});

it("filters by outcome and kind on the server, and resets", async () => {
  const fake = stubApi();
  await openAuditLog();
  await screen.findByText("Showing 3 of 3 events");

  fireEvent.change(screen.getByLabelText("Filter by outcome"), { target: { value: "Failed" } });
  expect(await screen.findByText("Showing 1 of 1 events")).toBeInTheDocument();
  expect(fake.eventQueries.at(-1)).toContain("outcome=failure");
  expect(screen.queryByText("User created")).not.toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Filter by outcome"), { target: { value: "All outcomes" } });
  fireEvent.change(screen.getByLabelText("Filter by kind of event"), { target: { value: "Admin changes" } });
  expect(await screen.findByText("Showing 1 of 1 events")).toBeInTheDocument();
  expect(fake.eventQueries.at(-1)).toContain("category=admin");
  expect(screen.getByText("User created")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
  expect(await screen.findByText("Showing 3 of 3 events")).toBeInTheDocument();
});

it("searches the log without sending a request for every keystroke", async () => {
  const fake = stubApi();
  await openAuditLog();
  await screen.findByText("Showing 3 of 3 events");
  const before = fake.eventQueries.length;
  const box = screen.getByLabelText("Search the audit log");
  for (const value of ["1", "19", "192"]) fireEvent.change(box, { target: { value } });
  expect(await screen.findByText("Showing 1 of 1 events")).toBeInTheDocument();
  expect(fake.eventQueries.slice(before)).toEqual(["?search=192&limit=25&offset=0"]);
  fireEvent.change(box, { target: { value: "nothing-matches-this" } });
  expect(await screen.findByText("No events match these filters.")).toBeInTheDocument();
});

it("pages with Load more", async () => {
  const many: ApiAuditEvent[] = Array.from({ length: 30 }, (_, index) =>
    fakeEvent({ actorEmail: `user${index}@acme.co`, occurredAt: new Date(Date.now() - index * 60_000).toISOString() }),
  );
  stubApi({ events: many });
  await openAuditLog();
  expect(await screen.findByText("Showing 25 of 30 events")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  expect(await screen.findByText("Showing 30 of 30 events")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
});

it("says so when a realm has no events yet, and when loading fails", async () => {
  stubApi({ events: [] });
  await openAuditLog();
  expect(await screen.findByText(/No events in acme-production yet/)).toBeInTheDocument();
  cleanup();
  vi.unstubAllGlobals();

  stubApi({ failEvents: "http" });
  await openAuditLog();
  expect(await screen.findByRole("alert")).toHaveTextContent("The server had a problem.");
  expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
});

it("shows only the selected realm's events", async () => {
  stubApi();
  await openAuditLog();
  await screen.findByText("Showing 3 of 3 events");
  fireEvent.click(screen.getByRole("button", { name: /acme-production/ }));
  fireEvent.click(screen.getByRole("option", { name: /acme-staging/ }));
  expect(await screen.findByText(/No events in acme-staging yet/)).toBeInTheDocument();
  expect(screen.queryByText("sam.rivera@acme.co")).not.toBeInTheDocument();
});

it("renders hostile text as text", async () => {
  stubApi({
    events: [
      fakeEvent({
        actorEmail: "<img src=x onerror=alert(1)>@evil.co",
        userAgent: "<script>alert(1)</script>",
        reason: "<b>boom</b>",
        outcome: "failure",
      }),
    ],
  });
  await openAuditLog();
  expect(await screen.findByText("<img src=x onerror=alert(1)>@evil.co")).toBeInTheDocument();
  expect(document.querySelector("img[src='x']")).toBeNull();
  expect(document.querySelector("tbody script, tbody b")).toBeNull();
});

it("the overview shows real recent events and counts, not sample data", async () => {
  stubApi();
  render(<App />);
  await screen.findByRole("button", { name: /acme-production/ });
  const recent = within(
    await screen.findByRole("heading", { name: "Recent events" }).then((heading) => heading.closest("section")!),
  );
  expect(await recent.findByText("User created")).toBeInTheDocument();
  expect(recent.getByText(/sam\.rivera@acme\.co · Wrong password/)).toBeInTheDocument();
  expect(screen.queryByText("mia.chen@acme.co · Admin console")).not.toBeInTheDocument();
  expect(screen.queryByText("8,642")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /View audit log/ }));
  expect(await screen.findByRole("heading", { level: 1, name: "Audit log" })).toBeInTheDocument();
});

it("keeps the old /authentication address working", async () => {
  stubApi();
  window.history.replaceState({}, "", "/authentication");
  render(<App />);
  expect(await screen.findByRole("heading", { level: 1, name: "Audit log" })).toBeInTheDocument();
});

it("has fixtures that match the page (guards the fake API)", () => {
  expect(defaultEvents().map((event) => event.type)).toEqual(["user.create", "login", "login"]);
});
