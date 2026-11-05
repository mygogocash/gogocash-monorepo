// @vitest-environment happy-dom
/**
 * The plan pop-up's own keyboard rules (#4213, review L2): Escape is ignored
 * while a save is on its way, and Tab stays inside the pop-up in both
 * directions. The page test covers the page's own guard on closing.
 */
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import PlanDialog, { type PlanDialogProps } from "./PlanDialog";
import { planDraftFrom } from "./subscriptionModel";
import { PLAN_MONTHLY } from "./subscriptionFixtures";

afterEach(() => {
  cleanup();
});

function renderDialog(over: Partial<PlanDialogProps> = {}) {
  const props: PlanDialogProps = {
    title: "Edit plan: Monthly plan",
    draft: planDraftFrom(PLAN_MONTHLY),
    onDraftChange: vi.fn(),
    problems: {},
    changed: true,
    busy: false,
    error: null,
    onSave: vi.fn(),
    onClose: vi.fn(),
    ...over,
  };
  render(
    <>
      <button type="button">Behind the pop-up</button>
      <PlanDialog {...props} />
    </>,
  );
  return props;
}

describe("PlanDialog: keyboard", () => {
  it("Escape closes when idle", async () => {
    const user = userEvent.setup();
    const props = renderDialog();
    await user.keyboard("{Escape}");
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("Escape does nothing while a save is on its way", async () => {
    const user = userEvent.setup();
    const props = renderDialog({ busy: true });
    await user.keyboard("{Escape}");
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("Tab from Save plan wraps to the first control, Shift+Tab wraps back", async () => {
    const user = userEvent.setup();
    renderDialog();
    const dialog = screen.getByRole("dialog", {
      name: "Edit plan: Monthly plan",
    });
    const save = within(dialog).getByRole("button", { name: "Save plan" });
    const close = within(dialog).getByRole("button", { name: "Close" });

    save.focus();
    await user.tab();
    expect(document.activeElement).toBe(close);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(save);
  });

  it("Tab from Cancel, with Save plan off, wraps inside (review r2 L7 Z)", async () => {
    const user = userEvent.setup();
    renderDialog({ changed: false });
    const dialog = screen.getByRole("dialog", {
      name: "Edit plan: Monthly plan",
    });
    expect(
      within(dialog).getByRole("button", { name: "Save plan" }),
    ).toHaveProperty("disabled", true);
    within(dialog).getByRole("button", { name: "Cancel" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Close" }),
    );
  });

  it("a focus move behind the pop-up (Cmd/Ctrl+K, a script) comes back to the field that had it (#5210)", () => {
    renderDialog();
    const name = screen.getByLabelText("Plan name");
    expect(name).toHaveFocus();
    screen.getByRole("button", { name: "Behind the pop-up" }).focus();
    expect(name).toHaveFocus();
  });

  it("Tab from the pop-up itself, while saving, stays inside", async () => {
    const user = userEvent.setup();
    renderDialog({ busy: true });
    const dialog = screen.getByRole("dialog", {
      name: "Edit plan: Monthly plan",
    });
    // A save turns every control off and rests focus on the pop-up.
    expect(document.activeElement).toBe(dialog);
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(
      screen.getByRole("button", { name: "Behind the pop-up" }),
    );
  });
});

describe("PlanDialog: fields (review round 2)", () => {
  it("caps the plan name at 80 characters (L7 AV)", () => {
    renderDialog();
    expect(screen.getByLabelText("Plan name").getAttribute("maxlength")).toBe(
      "80",
    );
  });

  it("opens Billing on Pick a cycle for a cycle it does not know (L3)", () => {
    renderDialog({
      draft: { ...planDraftFrom(PLAN_MONTHLY), billingCycle: "" },
    });
    const billing = screen.getByLabelText("Billing") as HTMLSelectElement;
    expect(billing.value).toBe("");
    expect(billing.selectedOptions[0]?.text).toBe("Pick a cycle");
    expect(billing.options[0]?.disabled).toBe(true);
  });

  it("names the plan's own currency under Price (L5)", () => {
    renderDialog({ currency: "VND" });
    expect(screen.getByText("VND")).toBeTruthy();
    expect(screen.queryByText("THB")).toBeNull();
  });
});

describe("PlanDialog: the API's plan fields (#5286)", () => {
  it("offers Active or Inactive, and no Draft or Archived", () => {
    renderDialog();
    expect(
      screen.getAllByRole("radio").map((radio) => radio.getAttribute("value")),
    ).toEqual(["active", "inactive"]);
    expect(screen.getByRole("radio", { name: "Active" })).toHaveProperty(
      "checked",
      true,
    );
    expect(screen.queryByRole("radio", { name: "Draft" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Archived" })).toBeNull();
    expect(screen.queryByText(/draft|archived/i)).toBeNull();
  });

  it("asks for a description, capped at 200 characters, and says what is missing", () => {
    renderDialog({
      draft: { ...planDraftFrom(PLAN_MONTHLY), description: "" },
      problems: { description: "Say in a few words what the plan gives." },
    });
    const description = screen.getByLabelText("Description");
    expect(description.getAttribute("maxlength")).toBe("200");
    expect(
      screen.getByText("Say in a few words what the plan gives."),
    ).toBeTruthy();
  });

  it("has no grace-days field or line", () => {
    renderDialog();
    expect(screen.queryByLabelText(/grace/i)).toBeNull();
    expect(screen.queryByText(/grace/i)).toBeNull();
  });
});

describe("PlanDialog: while saving (review r3 L5)", () => {
  it("locks the plan name, the description and the status while a save is on its way (D8, D9)", () => {
    renderDialog({ busy: true });
    expect(screen.getByLabelText("Plan name")).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("Description")).toHaveProperty(
      "disabled",
      true,
    );
    for (const name of ["Active", "Inactive"]) {
      expect(screen.getByRole("radio", { name })).toHaveProperty(
        "disabled",
        true,
      );
    }
  });

  it("leaves them open when idle", () => {
    renderDialog();
    expect(screen.getByLabelText("Plan name")).toHaveProperty(
      "disabled",
      false,
    );
    for (const name of ["Active", "Inactive"]) {
      expect(screen.getByRole("radio", { name })).toHaveProperty(
        "disabled",
        false,
      );
    }
  });
});
