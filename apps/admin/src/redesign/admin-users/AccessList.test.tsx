// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import AccessList from "./AccessList";

afterEach(cleanup);

describe("AccessList", () => {
  it("AccessList > given an Editor > then each menu section shows how many actions are ticked", () => {
    render(<AccessList position="editor" granterApiRole="superadmin" />);
    expect(screen.getByRole("button", { name: /Inbox.*5 of 5/ })).toBeTruthy();
    expect(screen.getByText(/of 113 actions/)).toBeTruthy();
  });

  it("AccessList > given a section is opened > then its actions show ticked as the position starts, read only until the server saves them", () => {
    render(<AccessList position="accountant" granterApiRole="superadmin" />);
    fireEvent.click(screen.getByRole("button", { name: /^Money/ }));
    const paid = screen.getByRole("checkbox", {
      name: /Mark a crypto payout as paid/,
    });
    expect(paid).toBeChecked();
    expect(paid).toBeDisabled();
    const give = screen.getByRole("checkbox", {
      name: /Give a money reward to a member/,
    });
    expect(give).not.toBeChecked();
    expect(screen.getAllByText("Money").length).toBeGreaterThan(0);
  });

  it("AccessList > given an Admin is giving access > then actions an Admin cannot do say why", () => {
    render(<AccessList position="editor" granterApiRole="approver" />);
    fireEvent.click(screen.getByRole("button", { name: /^Money/ }));
    const fee = screen.getByRole("checkbox", {
      name: /Change the cashback fee/,
    });
    const row = fee.closest("label") as HTMLElement;
    expect(
      within(row).getByText(
        "You cannot do this yourself, so you cannot give it",
      ),
    ).toBeTruthy();
  });

  it("AccessList > given a Super Admin > then everything is ticked and the list says nothing can be unticked", () => {
    render(<AccessList position="super_admin" granterApiRole="superadmin" />);
    expect(screen.getByText("113 of 113 actions")).toBeTruthy();
    expect(
      screen.getByText(
        "A Super Admin can do everything. Nothing here can be unticked.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Reset to/ })).toBeNull();
  });

  it("AccessList > given a custom role > then it points to the Roles page for its ticks", () => {
    render(<AccessList position="ops_lead" granterApiRole="superadmin" />);
    expect(
      screen.getByText("A custom role's ticks are set on the Roles page."),
    ).toBeTruthy();
  });
});
