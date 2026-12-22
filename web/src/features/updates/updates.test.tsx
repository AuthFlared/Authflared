import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { UpdateNotice } from "./UpdateNotice";
import type { Version } from "./useVersion";

const version = (patch: Partial<Version> = {}): Version => ({
  version: "0.1.0",
  latest: "0.2.0",
  updateAvailable: true,
  securityUpdate: false,
  releaseUrl: "https://github.com/Authflared/Authflared/releases/tag/v0.2.0",
  ...patch,
});
const notice = () => screen.queryByRole("region", { name: "Update available" });

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

it("shows nothing when up to date or when the check could not be made", () => {
  const { rerender } = render(<UpdateNotice version={null} />);
  expect(notice()).toBeNull();
  rerender(<UpdateNotice version={version({ latest: "0.1.0", updateAvailable: false })} />);
  expect(notice()).toBeNull();
});

it("can dismiss an ordinary update until the next one", () => {
  render(<UpdateNotice version={version()} />);
  expect(notice()).toHaveTextContent("Update available: Authflared 0.2.0");
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(notice()).toBeNull();
  cleanup();
  render(<UpdateNotice version={version()} />);
  expect(notice()).toBeNull();
  cleanup();
  render(<UpdateNotice version={version({ latest: "0.3.0" })} />);
  expect(notice()).toBeInTheDocument();
});

it("keeps showing a security update, even one whose version was dismissed", () => {
  window.localStorage.setItem("authflared:dismissed-update", "0.2.0");
  render(<UpdateNotice version={version({ securityUpdate: true })} />);
  expect(notice()).toHaveTextContent("Security update available");
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
});
