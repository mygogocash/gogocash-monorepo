// @vitest-environment happy-dom
/**
 * #5710, UX audit 16 (WCAG 2.4.3): a dialog opened from a menu item that is
 * gone by the time it closes must not leave focus on the page body. Dialog and
 * ConfirmDialog hand focus to `returnFocus`, which the page names (a row's
 * More button, else its main panel).
 *
 * Review round 1 (M1): with no `returnFocus`, the Dialog takes no focus of its
 * own on close. Pages that place focus themselves once a dialog closes, and
 * only while focus is on the body (Refresh from partner, Product access,
 * Subscription), run their effects after the Dialog's close cleanup, so a
 * fallback there took the move from them.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { focusablePage } from "../frame/focusablePage";

import ConfirmDialog from "./ConfirmDialog";
import Dialog from "./Dialog";

afterEach(cleanup);

/**
 * A row with a More button whose menu item opens the dialog and then leaves.
 * `fallback` is what the page names when the opener has gone: the More button
 * (`more`), its main panel (`main`), or nothing (`none`). `headingOnClose`
 * draws a page that focuses its own heading once the dialog closes, only
 * while focus is on the body, as Refresh from partner and Subscription do.
 */
function RowMenuPage({
  fallback,
  kind,
  headingOnClose = false,
}: {
  fallback: "more" | "main" | "none";
  kind: "confirm" | "dialog";
  headingOnClose?: boolean;
}) {
  const moreRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [menu, setMenu] = useState(false);
  const [open, setOpen] = useState(false);
  const wasOpen = useRef(false);
  useEffect(() => {
    const closed = wasOpen.current && !open;
    wasOpen.current = open;
    if (!headingOnClose || !closed) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    headingRef.current?.focus();
  }, [open, headingOnClose]);
  const close = () => setOpen(false);
  const returnFocus =
    fallback === "more"
      ? () => moreRef.current
      : fallback === "main"
        ? () => focusablePage(mainRef.current)
        : undefined;
  return (
    <main ref={mainRef}>
      <h1 ref={headingRef} tabIndex={-1}>
        Admins
      </h1>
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

async function closeBy(how: string, user: ReturnType<typeof userEvent.setup>) {
  if (how === "Cancel") {
    await user.click(screen.getByRole("button", { name: "Cancel" }));
  } else {
    await user.keyboard("{Escape}");
  }
  expect(screen.queryByRole("dialog")).toBeNull();
}

describe.each(["confirm", "dialog"] as const)(
  "%s opened from a menu item",
  (kind) => {
    it.each(["Cancel", "Escape"])(
      "given returnFocus and %s > then focus lands on the More button, not the body",
      async (how) => {
        render(<RowMenuPage fallback="more" kind={kind} />);
        const user = await openFromMenu();
        await closeBy(how, user);
        expect(
          screen.getByRole("button", { name: "More for mali" }),
        ).toHaveFocus();
      },
    );

    it.each(["Cancel", "Escape"])(
      "given returnFocus names the main panel and %s > then focus lands on it, not the body",
      async (how) => {
        render(<RowMenuPage fallback="main" kind={kind} />);
        const user = await openFromMenu();
        await closeBy(how, user);
        expect(document.activeElement).not.toBe(document.body);
        expect(document.activeElement).toBe(document.querySelector("main"));
      },
    );

    it.each(["Cancel", "Escape"])(
      "given no returnFocus, and a page that focuses its heading once the dialog closes, and %s > then the page's own move wins, not the main panel (review M1)",
      async (how) => {
        render(<RowMenuPage fallback="none" kind={kind} headingOnClose />);
        const user = await openFromMenu();
        await closeBy(how, user);
        expect(screen.getByRole("heading", { name: "Admins" })).toHaveFocus();
      },
    );

    it("given the main panel took focus > then it is not a tab stop once focus leaves it", async () => {
      render(<RowMenuPage fallback="main" kind={kind} />);
      const user = await openFromMenu();
      await user.keyboard("{Escape}");
      const main = document.querySelector("main") as HTMLElement;
      expect(main.getAttribute("tabindex")).toBe("-1");
      await user.click(screen.getByRole("button", { name: "More for mali" }));
      expect(main.hasAttribute("tabindex")).toBe(false);
    });
  },
);
