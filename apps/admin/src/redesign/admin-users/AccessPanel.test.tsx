// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AccessPanel from "./AccessPanel";

afterEach(cleanup);

const support = {
  name: "support",
  email: "support@gogocash.co",
  roleId: "support",
  countriesLabel: "Everywhere",
};

describe("AccessPanel", () => {
  it("AccessPanel > given a Super Admin opens an Editor > then it shows their position, countries and what they can do, with Save access off until the server saves ticks", () => {
    render(
      <AccessPanel
        open
        person={support}
        granterApiRole="superadmin"
        customRoles={[]}
        onClose={vi.fn()}
      />,
    );
    const panel = screen.getByRole("dialog", { name: "support" });
    expect(panel).toBeTruthy();
    expect(screen.getByText("support@gogocash.co · Editor")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /^Editor/ })).toBeChecked();
    expect(screen.getByText("Everywhere")).toBeTruthy();
    expect(screen.getByText("What they can do")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save access" })).toBeDisabled();
  });

  it("AccessPanel > given an Admin opens an Editor > then it says they give only what they can do", () => {
    render(
      <AccessPanel
        open
        person={support}
        granterApiRole="approver"
        customRoles={[]}
        onClose={vi.fn()}
      />,
    );
    expect(
      screen.getByText("You can give only what you can do yourself."),
    ).toBeTruthy();
  });

  it("AccessPanel > given an Admin opens an Accountant > then it is read only and says who can change it", () => {
    render(
      <AccessPanel
        open
        person={{ ...support, name: "finance", roleId: "accountant" }}
        granterApiRole="approver"
        customRoles={[]}
        onClose={vi.fn()}
      />,
    );
    expect(
      screen.getByText(
        "Only a Super Admin can change a Super Admin, Admin or Accountant.",
      ),
    ).toBeTruthy();
  });
});
