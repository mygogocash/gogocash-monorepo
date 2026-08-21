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
});
