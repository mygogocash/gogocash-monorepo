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
