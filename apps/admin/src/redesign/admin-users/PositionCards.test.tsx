// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import PositionCards from "./PositionCards";

const CUSTOM = [{ id: "ops_lead", label: "Ops lead" }];

afterEach(cleanup);

describe("PositionCards", () => {
  it("PositionCards > given a Super Admin > then every position and custom role can be picked", () => {
    const onChange = vi.fn();
    render(
      <PositionCards
        value="admin"
        granterApiRole="superadmin"
        customRoles={CUSTOM}
        onChange={onChange}
      />,
    );
    for (const name of [
      "Super Admin",
      "Admin",
      "Accountant",
      "Editor",
      "Viewer",
      "Ops lead",
    ]) {
      expect(
        screen.getByRole("radio", { name: new RegExp(`^${name}`) }),
      ).not.toBeDisabled();
    }
    fireEvent.click(screen.getByRole("radio", { name: /^Viewer/ }));
    expect(onChange).toHaveBeenCalledWith("viewer");
  });

  it("PositionCards > given an Admin > then only Editor and Viewer can be picked, the rest say why", () => {
    render(
      <PositionCards
        value="editor"
        granterApiRole="approver"
        customRoles={CUSTOM}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("radio", { name: /^Editor/ })).not.toBeDisabled();
    expect(screen.getByRole("radio", { name: /^Viewer/ })).not.toBeDisabled();
    expect(screen.getByRole("radio", { name: /^Admin/ })).toBeDisabled();
    expect(
      screen.getByText("Only a Super Admin can add an Accountant."),
    ).toBeTruthy();
    expect(
      screen.getByText("Only a Super Admin can give a custom role."),
    ).toBeTruthy();
  });

  it("PositionCards > given read only > then nothing can be picked", () => {
    render(
      <PositionCards
        value="editor"
        granterApiRole="superadmin"
        customRoles={[]}
        readOnly
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("radio", { name: /^Editor/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /^Editor/ })).toBeChecked();
  });
});
