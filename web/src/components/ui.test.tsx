import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Button, LoadingState, Spinner, TextButton } from "./ui";

afterEach(cleanup);

it("a loading button is disabled, announced as busy, and shows a spinner instead of its icon", () => {
  render(
    <Button loading icon={<svg data-testid="icon" />}>
      Saving…
    </Button>,
  );
  const button = screen.getByRole("button", { name: "Saving…" });
  expect(button).toBeDisabled();
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(button.querySelector(".spinner")).not.toBeNull();
  expect(screen.queryByTestId("icon")).toBeNull();
});

it("an idle button has no spinner, keeps its icon, and is not marked busy", () => {
  render(<Button icon={<svg data-testid="icon" />}>Save</Button>);
  const button = screen.getByRole("button", { name: "Save" });
  expect(button).toBeEnabled();
  expect(button).not.toHaveAttribute("aria-busy");
  expect(button.querySelector(".spinner")).toBeNull();
  expect(screen.getByTestId("icon")).toBeInTheDocument();
});

it("a button that is disabled for another reason stays disabled when not loading", () => {
  render(<Button disabled>Delete</Button>);
  expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
});

it("a loading text button shows a spinner and cannot be clicked again", () => {
  render(<TextButton loading>Load more</TextButton>);
  const button = screen.getByRole("button", { name: "Load more" });
  expect(button).toBeDisabled();
  expect(button.querySelector(".spinner")).not.toBeNull();
});

it("a loading list announces what it is loading", () => {
  render(<LoadingState>Loading users…</LoadingState>);
  expect(screen.getByRole("status")).toHaveTextContent("Loading users…");
  expect(screen.getByRole("status").querySelector(".spinner")).not.toBeNull();
});

it("the spinner itself is decorative", () => {
  const { container } = render(<Spinner />);
  expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
});
