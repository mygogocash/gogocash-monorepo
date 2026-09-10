// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminListCard } from "./AdminListCard";

afterEach(cleanup);

describe("AdminListCard", () => {
  it("given a title, status, and action > then all three are visible", () => {
    render(
      <AdminListCard
        title="Ada User"
        status={<span>Active</span>}
        actions={<button type="button">Actions</button>}
      />,
    );
    expect(screen.getByText("Ada User")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actions" })).toBeInTheDocument();
  });

  it("given facts > then each label and value is shown", () => {
    render(
      <AdminListCard
        title="Ada User"
        facts={[
          { label: "Email", value: "ada@example.com" },
          { label: "Market", value: "TH" },
        ]}
      />,
    );
    expect(screen.getByText("Email")).toBeInTheDocument();
    expect(screen.getByText("ada@example.com")).toBeInTheDocument();
    expect(screen.getByText("Market")).toBeInTheDocument();
    expect(screen.getByText("TH")).toBeInTheDocument();
  });

  it("given onClick > when the card body is clicked > then it fires, and Actions does not", () => {
    const onClick = vi.fn();
    render(
      <AdminListCard
        title="Ada User"
        onClick={onClick}
        actions={
          <button type="button" onClick={(e) => e.stopPropagation()}>
            Actions
          </button>
        }
      />,
    );
    fireEvent.click(screen.getByText("Ada User"));
    expect(onClick).toHaveBeenCalledTimes(1);
    onClick.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Actions" }));
    expect(onClick).not.toHaveBeenCalled();
  });

  /**
   * The keyboard twin of the case above, and it was live: the wrapper stopped
   * `click` but the card's own `onKeyDown` still saw Enter and Space from
   * inside the Actions slot, so a keyboard operator pressing Actions opened the
   * row instead of the menu. On the withdraw queue that is the payout modal.
   *
   * The Actions child here deliberately does NOT stop the event itself — the
   * sibling case above passes even with the card's guard deleted, because its
   * stub does the stopping. This one has to fail if the card stops guarding.
   */
  it("given onClick > when Actions is activated by keyboard > then the card does not open", () => {
    const onClick = vi.fn();
    const onSelect = vi.fn();
    render(
      <AdminListCard
        title="Ada User"
        onClick={onClick}
        actions={
          <button type="button" onClick={onSelect}>
            Actions
          </button>
        }
      />,
    );

    const trigger = screen.getByRole("button", { name: "Actions" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onClick).not.toHaveBeenCalled();

    fireEvent.keyDown(trigger, { key: " " });
    expect(onClick).not.toHaveBeenCalled();

    // The card itself still opens from the keyboard — the guard is scoped to
    // the Actions slot, not a blanket removal of keyboard access.
    fireEvent.keyDown(screen.getByText("Ada User"), { key: "Enter" });
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
