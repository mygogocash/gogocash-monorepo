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
 *
 * With the kit's motion (#5709 M2) the dialog stays mounted, inert, while it
 * leaves: the same rules hold at once, and focus never stays in the leaving
 * dialog.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { focusablePage } from "../frame/focusablePage";
import { MotionReadyProbe, waitForMotion } from "../testing/motion";

import ConfirmDialog from "./ConfirmDialog";
import Dialog from "./Dialog";
import MotionRoot, { KitPresence } from "./MotionRoot";

afterEach(cleanup);

/**
 * A row with a More button whose menu item opens the dialog and then leaves.
 * `fallback` is what the page names when the opener has gone: the More button
 * (`more`), its main panel (`main`), or nothing (`none`). `headingOnClose`
 * draws a page that focuses its own heading once the dialog closes, only
 * while focus is on the body, as Refresh from partner and Subscription do.
 * `presence` draws the plain Dialog in KitPresence, keyed per opening, so it
 * leaves with the kit's motion as ConfirmDialog does.
 */
function RowMenuPage({
  fallback,
  kind,
  headingOnClose = false,
  presence = false,
}: {
  fallback: "more" | "main" | "none";
  kind: "confirm" | "dialog";
  headingOnClose?: boolean;
  presence?: boolean;
}) {
  const moreRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [menu, setMenu] = useState(false);
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(0);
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
              setOpening((n) => n + 1);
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
      ) : presence ? (
        <KitPresence>
          {open ? (
            <Dialog
              key={opening}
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
        </KitPresence>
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

describe.each(["confirm", "dialog"] as const)(
  "%s opened from a menu item, leaving with the kit's motion (#5709 M2)",
  (kind) => {
    /**
     * Renders the page in a loaded MotionRoot and opens the dialog from the
     * menu, then closes it by `how`, all before any frame of motion has run.
     * Returns the leaving dialog.
     */
    async function openAndClose(
      how: string,
      props: { fallback: "more" | "main" | "none"; headingOnClose?: boolean },
    ) {
      render(
        <MotionRoot>
          <MotionReadyProbe />
          <RowMenuPage {...props} kind={kind} presence />
        </MotionRoot>,
      );
      await waitForMotion();
      const more = screen.getByRole("button", { name: "More for mali" });
      more.focus();
      fireEvent.click(more);
      const item = screen.getByRole("menuitem", { name: "Remove" });
      item.focus();
      fireEvent.click(item);
      const dialog = screen.getByRole("dialog");
      expect(dialog.contains(document.activeElement)).toBe(true);
      if (how === "Cancel") {
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      } else {
        fireEvent.keyDown(document, { key: "Escape" });
      }
      expect(screen.queryByRole("dialog")).toBeNull();
      // Still leaving, inert, and holding no focus.
      expect(dialog.isConnected).toBe(true);
      expect(dialog.closest("[inert]")).not.toBeNull();
      expect(dialog.contains(document.activeElement)).toBe(false);
      return dialog;
    }

    it.each(["Cancel", "Escape"])(
      "given returnFocus and %s > then focus lands on the More button at once, never in the leaving dialog",
      async (how) => {
        await openAndClose(how, { fallback: "more" });
        expect(
          screen.getByRole("button", { name: "More for mali" }),
        ).toHaveFocus();
      },
    );

    it.each(["Cancel", "Escape"])(
      "given returnFocus names the main panel and %s > then focus lands on it at once, not the body",
      async (how) => {
        await openAndClose(how, { fallback: "main" });
        expect(document.activeElement).toBe(document.querySelector("main"));
      },
    );

    it.each(["Cancel", "Escape"])(
      "given no returnFocus, and a page that focuses its heading once the dialog closes, and %s > then the page's own move still wins while the dialog leaves (review M1)",
      async (how) => {
        await openAndClose(how, { fallback: "none", headingOnClose: true });
        expect(screen.getByRole("heading", { name: "Admins" })).toHaveFocus();
      },
    );
  },
);
