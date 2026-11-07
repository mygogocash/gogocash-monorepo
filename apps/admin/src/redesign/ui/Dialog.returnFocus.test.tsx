// @vitest-environment happy-dom
/**
 * #5710, UX audit 16 (WCAG 2.4.3): a dialog opened from a menu item that is
 * gone by the time it closes must not leave focus on the page body. Dialog and
 * ConfirmDialog fall back to `returnFocus`, and with none to the page's main
 * panel.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import ConfirmDialog from "./ConfirmDialog";
import Dialog from "./Dialog";

afterEach(cleanup);

/** A row with a More button whose menu item opens the dialog and then leaves. */
function RowMenuPage({
  withReturn,
  kind,
}: {
  withReturn: boolean;
  kind: "confirm" | "dialog";
}) {
  const moreRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const returnFocus = withReturn ? () => moreRef.current : undefined;
  return (
    <main>
      <h1>Admins</h1>
      <button ref={moreRef} type="button" onClick={() => setMenu(true)}>
        More for mali
      </button>
      {menu ? (
        <div role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(false);
              setOpen(true);
            }}
          >
            Remove
          </button>
        </div>
      ) : null}
      {kind === "confirm" ? (
        <ConfirmDialog
          open={open}
          title="Remove mali?"
          consequence="They lose access."
          confirmLabel="Remove admin"
          returnFocus={returnFocus}
          onConfirm={close}
          onCancel={close}
        />
      ) : open ? (
        <Dialog
          title="Remove mali?"
          returnFocus={returnFocus}
          onClose={close}
          footer={
            <button type="button" onClick={close}>
              Cancel
            </button>
          }
        >
          <p>They lose access.</p>
        </Dialog>
      ) : null}
    </main>
  );
}

async function openFromMenu() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "More for mali" }));
  await user.click(screen.getByRole("menuitem", { name: "Remove" }));
  expect(screen.getByRole("dialog")).toBeTruthy();
  return user;
}

describe.each(["confirm", "dialog"] as const)(
  "%s opened from a menu item",
  (kind) => {
    it.each(["Cancel", "Escape"])(
      "given returnFocus and %s > then focus lands on the More button, not the body",
      async (how) => {
        render(<RowMenuPage withReturn kind={kind} />);
        const user = await openFromMenu();
        if (how === "Cancel") {
          await user.click(screen.getByRole("button", { name: "Cancel" }));
        } else {
          await user.keyboard("{Escape}");
        }
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(
          screen.getByRole("button", { name: "More for mali" }),
        ).toHaveFocus();
      },
    );

    it.each(["Cancel", "Escape"])(
      "given no returnFocus and %s > then focus lands on the main panel, not the body",
      async (how) => {
        render(<RowMenuPage withReturn={false} kind={kind} />);
        const user = await openFromMenu();
        if (how === "Cancel") {
          await user.click(screen.getByRole("button", { name: "Cancel" }));
        } else {
          await user.keyboard("{Escape}");
        }
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(document.activeElement).not.toBe(document.body);
        expect(document.activeElement).toBe(document.querySelector("main"));
      },
    );

    it("given the main panel took focus > then it is not a tab stop once focus leaves it", async () => {
      render(<RowMenuPage withReturn={false} kind={kind} />);
      const user = await openFromMenu();
      await user.keyboard("{Escape}");
      const main = document.querySelector("main") as HTMLElement;
      expect(main.getAttribute("tabindex")).toBe("-1");
      await user.click(screen.getByRole("button", { name: "More for mali" }));
      expect(main.hasAttribute("tabindex")).toBe(false);
    });
  },
);
