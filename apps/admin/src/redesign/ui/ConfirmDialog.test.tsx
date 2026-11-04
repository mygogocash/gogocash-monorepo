// @vitest-environment happy-dom
/**
 * The ConfirmDialog card (#4351): the consequence, a reason saved to Platform
 * activity, the I checked tick, a button that names the result, Escape, Tab,
 * where focus goes, and where the dialog is drawn (the body, not a page column).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ConfirmDialog, { type ConfirmDialogProps } from "./ConfirmDialog";
import DetailPanel from "./DetailPanel";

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

/** A side panel, with the dialog's opener inside it and the dialog inside it or beside it. */
function PanelPage({
  inside,
  onPanelClose,
  onCancel,
}: {
  inside: boolean;
  onPanelClose: () => void;
  onCancel: () => void;
}) {
  const [open, setOpen] = useState(false);
  const opener = (
    <button type="button" onClick={() => setOpen(true)}>
      Switch off
    </button>
  );
  const dialog = (
    <ConfirmDialog
      open={open}
      title={TITLE}
      consequence={CONSEQUENCE}
      confirmLabel={ACTION}
      tone="danger"
      onConfirm={() => setOpen(false)}
      onCancel={() => {
        onCancel();
        setOpen(false);
      }}
    />
  );
  if (inside) {
    return (
      <DetailPanel open title="Shopee TH" onClose={onPanelClose}>
        {opener}
        {dialog}
      </DetailPanel>
    );
  }
  return (
    <>
      <DetailPanel open title="Shopee TH" onClose={onPanelClose}>
        {opener}
      </DetailPanel>
      {dialog}
    </>
  );
}

/**
 * The frame's search box: Cmd/Ctrl+K moves focus to it from anywhere, as the
 * redesign top bar (`frame/FrameTopBar.tsx`) and the classic header
 * (`layout/AppHeader.tsx`) do, from a bubble-phase listener on the document.
 */
function SearchBox() {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        ref.current?.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
  return <input ref={ref} type="search" aria-label="Search linked records" />;
}

/** A dialog whose action turns it busy, as a page's save does. */
function BusyPage() {
  const [busy, setBusy] = useState(false);
  return (
    <ConfirmDialog
      open
      title={TITLE}
      consequence={CONSEQUENCE}
      confirmLabel={ACTION}
      tone="danger"
      busy={busy}
      onConfirm={() => setBusy(true)}
      onCancel={() => {}}
    />
  );
}

async function openDialog(extra: Extra = {}) {
  const user = userEvent.setup();
  render(<Page {...extra} />);
  const opener = screen.getByRole("button", { name: "Switch off" });
  await user.click(opener);
  return { user, opener };
}

async function escapeFromPanel(inside: boolean) {
  const user = userEvent.setup();
  const onPanelClose = vi.fn();
  const onCancel = vi.fn();
  render(
    <PanelPage
      inside={inside}
      onPanelClose={onPanelClose}
      onCancel={onCancel}
    />,
  );
  const opener = screen.getByRole("button", { name: "Switch off" });
  await user.click(opener);
  expect(screen.getByRole("dialog", { name: TITLE })).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onPanelClose).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog", { name: TITLE })).toBeNull();
  expect(opener).toHaveFocus();
  // The closed dialog left no Escape handler behind: the next Escape is the
  // panel's.
  await user.keyboard("{Escape}");
  expect(onPanelClose).toHaveBeenCalledTimes(1);
  expect(onCancel).toHaveBeenCalledTimes(1);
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

  it("draws at the body, not inside a transformed page column", async () => {
    const user = userEvent.setup();
    render(
      <div data-testid="column" style={{ transform: "translateY(0)" }}>
        <Page />
      </div>,
    );
    await user.click(screen.getByRole("button", { name: "Switch off" }));
    const dialog = screen.getByRole("dialog", { name: TITLE });
    expect(screen.getByTestId("column").contains(dialog)).toBe(false);
    expect(dialog.closest('[data-testid="column"]')).toBeNull();
  });

  it("Escape with the dialog inside a side panel cancels once, leaves the panel open, and returns focus to the opener", async () => {
    await escapeFromPanel(true);
  });

  it("Escape with the dialog beside a side panel cancels once, leaves the panel open, and returns focus to the opener", async () => {
    await escapeFromPanel(false);
  });

  it("while busy, Tab keeps focus inside the dialog", async () => {
    const user = userEvent.setup();
    render(<BusyPage />);
    const confirm = screen.getByRole("button", { name: ACTION });
    await user.click(confirm);
    const dialog = screen.getByRole("dialog", { name: TITLE });
    expect(confirm).toBeDisabled();
    // Every control is off, so focus rests on the dialog itself. A browser
    // focuses a div only with a tabindex; happy-dom focuses any div, so the
    // attribute is checked here.
    expect(dialog).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(dialog);
    await user.keyboard("{Tab}");
    expect(document.activeElement).toBe(dialog);
  });

  it("a press on the dimmed page keeps focus where it is, so Tab cannot reach the page behind; a press inside the dialog is left alone", async () => {
    await openDialog();
    const dialog = screen.getByRole("dialog", { name: TITLE });
    const scrim = dialog.parentElement as HTMLElement;
    // fireEvent returns false when a handler called preventDefault. On the
    // scrim, that stops the browser moving focus to the body.
    expect(fireEvent.mouseDown(scrim)).toBe(false);
    expect(fireEvent.mouseDown(screen.getByText(CONSEQUENCE))).toBe(true);
    expect(fireEvent.mouseDown(dialog)).toBe(true);
  });

  it("focus on the dialog itself, Tab enters at the first control", async () => {
    const { user } = await openDialog();
    const dialog = screen.getByRole("dialog", { name: TITLE });
    dialog.focus();
    await user.keyboard("{Tab}");
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });

  it("the dialog is no taller than the window and scrolls inside itself, so its buttons stay reachable at 200% zoom", async () => {
    await openDialog();
    const dialog = screen.getByRole("dialog", { name: TITLE });
    expect(dialog.className).toContain("max-h-full");
    expect(dialog.className).toContain("overflow-y-auto");
  });

  it("a typed reason survives busy, then a refusal", () => {
    const base = {
      open: true,
      title: TITLE,
      consequence: CONSEQUENCE,
      confirmLabel: ACTION,
      reason: { required: false },
      onConfirm: () => {},
      onCancel: () => {},
    };
    const { rerender } = render(<ConfirmDialog {...base} />);
    fireEvent.change(
      screen.getByRole("textbox", { name: "Reason (optional)" }),
      { target: { value: "Partner paused" } },
    );
    rerender(<ConfirmDialog {...base} busy />);
    rerender(
      <ConfirmDialog {...base} error="Shopee TH has 2 live programs." />,
    );
    expect(
      screen.getByRole("textbox", { name: "Reason (optional)" }),
    ).toHaveValue("Partner paused");
  });

  it.each([
    ["Cmd+K", "{Meta>}k{/Meta}"],
    ["Ctrl+K", "{Control>}k{/Control}"],
  ])(
    "%s while the dialog is open > focus stays on the reason, so the next keys go to the dialog and never to the search box behind (#5309)",
    async (_shortcut, keys) => {
      const user = userEvent.setup();
      render(
        <>
          <SearchBox />
          <Page reason={{ required: true }} />
        </>,
      );
      await user.click(screen.getByRole("button", { name: "Switch off" }));
      const field = screen.getByRole("textbox", { name: "Reason" });
      const search = screen.getByRole("searchbox", {
        name: "Search linked records",
      });
      await user.type(field, "Partner paused");
      await user.keyboard(keys);
      expect(field).toHaveFocus();
      await user.keyboard(" the program");
      expect(field).toHaveValue("Partner paused the program");
      expect(search).toHaveValue("");
    },
  );

  it("Cmd+K after the dialog closed > the search box takes focus as before, because the guard left with the dialog", async () => {
    const user = userEvent.setup();
    render(
      <>
        <SearchBox />
        <Page />
      </>,
    );
    await user.click(screen.getByRole("button", { name: "Switch off" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.keyboard("{Meta>}k{/Meta}");
    expect(
      screen.getByRole("searchbox", { name: "Search linked records" }),
    ).toHaveFocus();
  });
});
