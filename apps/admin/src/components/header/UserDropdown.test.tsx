// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import UserDropdown from "./UserDropdown";

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { name: "Admin", email: "admin@gogocash.co" } },
  }),
  signOut: vi.fn(),
}));

afterEach(cleanup);

describe("UserDropdown > frame look", () => {
  it("given the frame look > then the trigger shows two initials, as on the board (AD)", () => {
    render(<UserDropdown look="frame" />);
    const trigger = screen.getByRole("button", { name: "Open account menu" });
    expect(trigger).toHaveTextContent(/^AD$/);
  });

  it("given the frame look > then the menu still opens with the admin's email", () => {
    render(<UserDropdown look="frame" />);
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    expect(screen.getByText("admin@gogocash.co")).toBeInTheDocument();
  });

  it("given the default look > then the trigger keeps one initial", () => {
    render(<UserDropdown compact />);
    expect(
      screen.getByRole("button", { name: "Open account menu" }),
    ).toHaveTextContent(/^A$/);
  });
});
