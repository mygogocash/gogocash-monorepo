// @vitest-environment happy-dom
/**
 * The ConfirmDialog card (#4351): the consequence, a reason saved to Platform
 * activity, the I checked tick, a button that names the result, Escape, Tab
 * and where focus goes.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ConfirmDialog, { type ConfirmDialogProps } from "./ConfirmDialog";

afterEach(() => {
  cleanup();
});

const TITLE = "Switch off Shopee TH?";
const CONSEQUENCE =
  "Members stop seeing Shopee TH until it is switched on again.";
const ACTION = "Switch off Shopee TH";

type Extra = Partial<
  Pick<ConfirmDialogProps, "reason" | "check" | "busy" | "error">
> & {
  onConfirm?: (reason: string) => void;
  onCancel?: () => void;
};

/** A page with the button that opens the dialog. */
function Page({ onConfirm, onCancel, ...extra }: Extra) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Switch off
      </button>
      <ConfirmDialog
        open={open}
        title={TITLE}
        consequence={CONSEQUENCE}
        confirmLabel={ACTION}
        tone="danger"
        {...extra}
        onConfirm={(reason) => {
          onConfirm?.(reason);
          setOpen(false);
        }}
        onCancel={() => {
          onCancel?.();
          setOpen(false);
        }}
      />
    </>
  );
}

async function openDialog(extra: Extra = {}) {
  const user = userEvent.setup();
  render(<Page {...extra} />);
  const opener = screen.getByRole("button", { name: "Switch off" });
  await user.click(opener);
  return { user, opener };
}

describe("ConfirmDialog", () => {
  it("closed > renders nothing", () => {
    render(
      <ConfirmDialog
        open={false}
        title={TITLE}
        consequence={CONSEQUENCE}
        confirmLabel={ACTION}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("open > a modal dialog named by its question and described by the consequence; the button names the result", async () => {
    await openDialog();
    const dialog = screen.getByRole("dialog", { name: TITLE });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription(CONSEQUENCE);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(screen.getByRole("button", { name: ACTION })).toBeEnabled();
  });

  it("a required reason keeps the button off until it has words, and the trimmed reason goes to onConfirm", async () => {
    const onConfirm = vi.fn();
    const { user } = await openDialog({
      reason: { required: true },
      onConfirm,
    });
    const button = screen.getByRole("button", { name: ACTION });
    expect(screen.getByText("Saved to Platform activity")).toBeTruthy();
    expect(button).toBeDisabled();
    const field = screen.getByRole("textbox", { name: "Reason" });
    await user.type(field, "   ");
    expect(button).toBeDisabled();
    await user.type(field, "Partner paused the program  ");
    expect(button).toBeEnabled();
    await user.click(button);
    expect(onConfirm).toHaveBeenCalledWith("Partner paused the program");
  });

  it("an optional reason holds nothing back and sends an empty reason", async () => {
    const onConfirm = vi.fn();
    const { user } = await openDialog({
      reason: { required: false },
      onConfirm,
    });
    expect(
      screen.getByRole("textbox", { name: "Reason (optional)" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: ACTION }));
    expect(onConfirm).toHaveBeenCalledWith("");
  });

  it("an I checked tick keeps the button off until it is ticked", async () => {
    const sentence = "I checked the brand has no live campaign.";
    const { user } = await openDialog({ check: sentence });
    const button = screen.getByRole("button", { name: ACTION });
    const tick = screen.getByRole("checkbox", { name: sentence });
    expect(button).toBeDisabled();
    await user.click(tick);
    expect(button).toBeEnabled();
    await user.click(tick);
    expect(button).toBeDisabled();
  });

  it("busy > every control is off and Escape does nothing", async () => {
    const onCancel = vi.fn();
    const { user } = await openDialog({ busy: true, onCancel });
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("button", { name: ACTION })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("the server's refusal shows as it came", async () => {
    const error = "Shopee TH has 2 live programs. Switch them off first.";
    await openDialog({ error });
    expect(screen.getByRole("alert").textContent).toBe(error);
  });

  it("opening moves focus to the reason; Escape closes it and focus returns to the opener", async () => {
    const onCancel = vi.fn();
    const { user, opener } = await openDialog({
      reason: { required: true },
      onCancel,
    });
    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  });

  it("with no reason and no tick, Cancel takes focus; Cancel closes and focus returns to the opener", async () => {
    const { user, opener } = await openDialog();
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    await user.click(cancel);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  });

  it("Tab and Shift+Tab stay inside the dialog", async () => {
    await openDialog();
    const cancel = screen.getByRole("button", { name: "Cancel" });
    const confirm = screen.getByRole("button", { name: ACTION });
    confirm.focus();
    fireEvent.keyDown(confirm, { key: "Tab" });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(cancel, { key: "Tab", shiftKey: true });
    expect(confirm).toHaveFocus();
  });

  it("opening again starts fresh: the reason is empty and the button is off", async () => {
    const { user } = await openDialog({ reason: { required: true } });
    await user.type(screen.getByRole("textbox", { name: "Reason" }), "Typo");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Switch off" }));
    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("");
    expect(screen.getByRole("button", { name: ACTION })).toBeDisabled();
  });
});
