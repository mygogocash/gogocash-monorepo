// @vitest-environment happy-dom
/**
 * The Dialog card (#5210): the kit's one modal shell, which ConfirmDialog and
 * KeyShownOnce are drawn in and a page puts its form inside. One block per
 * rule: the portal, the scrim and the title; focus moves in on open; Tab wraps
 * and skips what the browser skips (off, also in a fieldset that is off;
 * hidden; inert; the rest of a radio group); Escape closes except while busy;
 * focus stays inside while busy; focus goes back to the opener or
 * `returnFocus` on close, also after the dialog is drawn anew while open; and
 * a focus move behind the dialog (Cmd/Ctrl+K, a script) is pulled back inside,
 * for the top dialog only (#5309 item 1).
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AnimatePresence } from "motion/react";
import { useRef, useState, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MotionReadyProbe, stubMedia, waitForMotion } from "../testing/motion";
import DetailPanel from "./DetailPanel";
import Dialog, { type DialogProps } from "./Dialog";
import MotionRoot from "./MotionRoot";
import { surfaceMotionProps } from "./motionTokens";

// The real motion props, with the calls recorded: a scrim fades the same way
// with and without reduced motion, so only its timing tells them apart, and
// motionTokens.test.ts pins the timing each call returns (review round 3 of
// PR #5748, L2).
vi.mock("./motionTokens", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./motionTokens")>();
  return { ...actual, surfaceMotionProps: vi.fn(actual.surfaceMotionProps) };
});

afterEach(() => {
  cleanup();
});

const TITLE = "Edit tier: GoGoPass Plus";

/** The dialog around a title, found by its heading so a missing name fails only the title test. */
function theDialog(title = TITLE): HTMLElement {
  const dialog = screen
    .getByRole("heading", { name: title })
    .closest<HTMLElement>('[role="dialog"]');
  if (!dialog) throw new Error(`no dialog around "${title}"`);
  return dialog;
}

function queryDialog(title = TITLE): HTMLElement | null {
  return screen.queryByRole("heading", { name: title });
}

function searchBox(): HTMLElement {
  return screen.getByRole("searchbox", { name: "Search linked records" });
}

function tierName(): HTMLElement {
  return screen.getByRole("textbox", { name: "Tier name" });
}

type PageProps = Partial<Omit<DialogProps, "children" | "onClose">> & {
  body?: ReactNode;
  onClose?: () => void;
  /** The dialog's key. A new one draws the dialog anew while it is open, as a page does when a read changes the dialog's words. */
  drawKey?: string;
};

/**
 * A page with the button that opens the dialog and, behind it, the frame's
 * search box. The dialog holds a field; its footer has Cancel and Save tier.
 */
function Page({ body, footer, onClose, drawKey, ...props }: PageProps) {
  const [open, setOpen] = useState(false);
  const close = () => {
    onClose?.();
    setOpen(false);
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Edit tier
      </button>
      <input type="search" aria-label="Search linked records" />
      {open ? (
        <Dialog
          key={drawKey}
          title={TITLE}
          {...props}
          onClose={close}
          footer={
            footer ?? (
              <>
                <button type="button" onClick={close}>
                  Cancel
                </button>
                <button type="button">Save tier</button>
              </>
            )
          }
        >
          {body ?? (
            <label>
              Tier name
              <input />
            </label>
          )}
        </Dialog>
      ) : null}
    </>
  );
}

async function openPage(props: PageProps = {}) {
  const user = userEvent.setup();
  render(<Page {...props} />);
  const opener = screen.getByRole("button", { name: "Edit tier" });
  await user.click(opener);
  return { user, opener, dialog: theDialog() };
}

describe("redesign Dialog", () => {
  describe("portal, scrim and title", () => {
    it("given a page column that keeps a transform > then the dialog is drawn at the body, over a scrim that dims the whole window", async () => {
      const user = userEvent.setup();
      render(
        <div data-testid="column" style={{ transform: "translateY(0)" }}>
          <Page />
        </div>,
      );
      await user.click(screen.getByRole("button", { name: "Edit tier" }));
      const dialog = theDialog();
      expect(screen.getByTestId("column").contains(dialog)).toBe(false);
      const scrim = dialog.parentElement as HTMLElement;
      expect(scrim.parentElement).toBe(document.body);
      // #5705: the scrim token, not ink, which turns near-white in dark.
      for (const name of ["fixed", "inset-0", "bg-ggc-scrim/55"]) {
        expect(scrim.classList.contains(name)).toBe(true);
      }
    });

    it("given a press on the scrim > then it is held, so focus stays in the dialog; a press inside is left alone", async () => {
      const { dialog } = await openPage();
      const scrim = dialog.parentElement as HTMLElement;
      // fireEvent returns false when a handler called preventDefault. On the
      // scrim, that stops the browser moving focus to the page body.
      expect(fireEvent.mouseDown(scrim)).toBe(false);
      expect(fireEvent.mouseDown(dialog)).toBe(true);
      expect(fireEvent.mouseDown(tierName())).toBe(true);
    });

    it("given a title and a subtitle > then a modal dialog named by its title (the h2) and described by the subtitle", async () => {
      const { dialog } = await openPage({
        subtitle: "842 members are on this tier.",
      });
      expect(dialog).toHaveAttribute("aria-modal", "true");
      expect(dialog).toHaveAccessibleName(TITLE);
      expect(dialog).toHaveAccessibleDescription(
        "842 members are on this tier.",
      );
      expect(screen.getByRole("heading", { level: 2, name: TITLE })).toBe(
        screen.getByRole("heading", { name: TITLE }),
      );
    });

    it("given describedBy > then the part it names describes the dialog, not the subtitle", async () => {
      const { dialog } = await openPage({
        subtitle: "Test key · made 28/10/2026 · 14:05",
        describedBy: "dialog-test-warning",
        body: (
          <p id="dialog-test-warning">
            This is the only time this key is shown.
          </p>
        ),
      });
      expect(dialog).toHaveAccessibleDescription(
        "This is the only time this key is shown.",
      );
    });

    it("given closeLabel > then the head has a close icon by that name, which closes the dialog", async () => {
      const onClose = vi.fn();
      const { user, dialog } = await openPage({ closeLabel: "Close", onClose });
      const close = screen.getByRole("button", { name: "Close" });
      expect(dialog.contains(close)).toBe(true);
      expect(close).toHaveAttribute("title", "Close");
      await user.click(close);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(queryDialog()).toBeNull();
    });

    it("given closeLabel while busy > then the close icon is off; without closeLabel there is no close icon", () => {
      const view = render(
        <Dialog title={TITLE} closeLabel="Close" busy onClose={() => {}}>
          <p>Saving the tier</p>
        </Dialog>,
      );
      expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
      view.unmount();
      render(
        <Dialog title={TITLE} onClose={() => {}}>
          <p>842 members are on this tier.</p>
        </Dialog>,
      );
      expect(theDialog().querySelector("button")).toBeNull();
    });

    it.each([
      [undefined, "max-w-[520px]"],
      [560, "max-w-[560px]"],
      [600, "max-w-[600px]"],
      [640, "max-w-[640px]"],
      [760, "max-w-[760px]"],
    ] as const)(
      "given width %s > then the dialog is at most %s wide, never taller than the window, and scrolls inside itself when zoomed in",
      (width, widthClass) => {
        render(
          <Dialog title={TITLE} width={width} onClose={() => {}}>
            <p>842 members are on this tier.</p>
          </Dialog>,
        );
        const dialog = theDialog();
        expect(dialog.classList.contains(widthClass)).toBe(true);
        expect(dialog.classList.contains("max-h-full")).toBe(true);
        expect(dialog.classList.contains("overflow-y-auto")).toBe(true);
      },
    );

    it("given a server render > then nothing at all, so what the dialog holds never reaches server HTML", () => {
      const html = renderToString(
        <Dialog title={TITLE} onClose={() => {}}>
          <p>ggc_test_000000000000000000000000</p>
        </Dialog>,
      );
      expect(html).toBe("");
    });
  });

  describe("placement sheet: the frame's section sheet (#5707)", () => {
    const classesOf = (node: HTMLElement) => node.className.split(/\s+/);

    it("given placement sheet > then a bottom sheet the window's width on a phone, clear of the home bar; from 768px a full-height side sheet at the start edge", async () => {
      const { dialog } = await openPage({
        placement: "sheet",
        closeLabel: "Close",
      });
      const scrim = dialog.parentElement as HTMLElement;
      expect(classesOf(scrim)).toEqual(
        expect.arrayContaining([
          "fixed",
          "inset-0",
          // #5705: the scrim token, which stays dark in dark mode.
          "bg-ggc-scrim/55",
          "items-end",
          "md:items-stretch",
          "md:justify-start",
          // Below the mock-mode banner, never under it.
          "pt-[var(--app-top-inset,0px)]",
        ]),
      );
      // Never ink, which turns near-white in dark (#5705).
      expect(
        classesOf(scrim).some((name) => name.startsWith("bg-ggc-ink")),
      ).toBe(false);
      // No gutter around a sheet: it meets the window's edges.
      expect(classesOf(scrim)).not.toContain("p-4");
      expect(classesOf(dialog)).toEqual(
        expect.arrayContaining([
          "w-full",
          "max-h-[85dvh]",
          "rounded-t-ggc-2xl",
          "pb-[env(safe-area-inset-bottom,0px)]",
          "overflow-y-auto",
          "md:h-full",
          "md:max-h-none",
          "md:w-80",
          "md:rounded-none",
        ]),
      );
      expect(classesOf(dialog)).not.toContain("max-w-[520px]");
      expect(dialog).toHaveAttribute("aria-modal", "true");
    });

    it("given placement sheet with more pages than fit (More holds 56) > then only the body scrolls, so the title and Close stay in view on a phone (review round 2 L1)", async () => {
      const { dialog } = await openPage({
        placement: "sheet",
        closeLabel: "Close",
        body: <a href="/transactions">Transactions</a>,
        footer: <button type="button">Done</button>,
      });
      const link = screen.getByRole("link", { name: "Transactions" });
      const body = link.parentElement as HTMLElement;
      expect(body.parentElement).toBe(dialog);
      expect(classesOf(body)).toEqual(
        expect.arrayContaining(["min-h-0", "overflow-y-auto"]),
      );
      // The head (title and Close) and the footer sit outside that scroll box.
      const close = screen.getByRole("button", { name: "Close" });
      const title = screen.getByRole("heading", { name: TITLE });
      const done = screen.getByRole("button", { name: "Done" });
      for (const part of [close, title, done]) {
        expect(body.contains(part)).toBe(false);
        expect(dialog.contains(part)).toBe(true);
      }
    });

    it("given the centred dialog > then its body is not a scroll box of its own: the whole dialog scrolls as before", async () => {
      await openPage({ body: <a href="/transactions">Transactions</a> });
      const body = screen.getByRole("link", { name: "Transactions" })
        .parentElement as HTMLElement;
      expect(classesOf(body)).not.toContain("overflow-y-auto");
      expect(classesOf(body)).not.toContain("min-h-0");
    });

    it("given placement sheet > then the close icon is a 44px touch target", async () => {
      await openPage({ placement: "sheet", closeLabel: "Close" });
      expect(classesOf(screen.getByRole("button", { name: "Close" }))).toEqual(
        expect.arrayContaining(["min-h-11", "min-w-11"]),
      );
    });

    it("given a press on a sheet's scrim > then it closes, focus back on the opener; a press inside leaves it open", async () => {
      const onClose = vi.fn();
      const { user, opener, dialog } = await openPage({
        placement: "sheet",
        onClose,
      });
      await user.click(tierName());
      expect(onClose).not.toHaveBeenCalled();
      await user.click(dialog);
      expect(onClose).not.toHaveBeenCalled();

      await user.click(dialog.parentElement as HTMLElement);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(queryDialog()).toBeNull();
      expect(document.activeElement).toBe(opener);
    });

    it("given a press on a sheet's scrim while busy > then nothing closes", () => {
      const onClose = vi.fn();
      render(
        <Dialog title={TITLE} placement="sheet" busy onClose={onClose}>
          <p>Saving the tier</p>
        </Dialog>,
      );
      const scrim = theDialog().parentElement as HTMLElement;
      fireEvent.mouseDown(scrim);
      fireEvent.mouseUp(scrim);
      fireEvent.click(scrim);
      expect(onClose).not.toHaveBeenCalled();
    });

    it("given a press that starts inside a sheet and is let go on its scrim (a drag to select a page's name), or the other way round > then it stays open; only a press that starts and ends on the scrim closes it (review L6)", () => {
      const onClose = vi.fn();
      render(
        <Dialog title={TITLE} placement="sheet" onClose={onClose}>
          <a href="/transactions">Transactions</a>
        </Dialog>,
      );
      const scrim = theDialog().parentElement as HTMLElement;
      const link = screen.getByRole("link", { name: "Transactions" });
      // The browser fires click on the nearest common ancestor: the scrim.
      fireEvent.mouseDown(link);
      fireEvent.mouseUp(scrim);
      fireEvent.click(scrim);
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.mouseDown(scrim);
      fireEvent.mouseUp(link);
      fireEvent.click(scrim);
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.mouseDown(scrim);
      fireEvent.mouseUp(scrim);
      fireEvent.click(scrim);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("given the centred dialog (no placement) > then a press on its scrim never closes it and its look is unchanged", async () => {
      const onClose = vi.fn();
      const { user, dialog } = await openPage({ onClose });
      const scrim = dialog.parentElement as HTMLElement;
      await user.click(scrim);
      expect(onClose).not.toHaveBeenCalled();
      expect(queryDialog()).not.toBeNull();
      expect(scrim.className).toBe(
        "bg-ggc-scrim/55 fixed inset-0 z-50 flex items-center justify-center p-4",
      );
      expect(classesOf(dialog)).toEqual(
        expect.arrayContaining([
          "rounded-ggc-2xl",
          "max-h-full",
          "max-w-[520px]",
        ]),
      );
    });
  });

  describe("placement palette: the command palette (#5796)", () => {
    const classesOf = (node: HTMLElement) => node.className.split(/\s+/);

    it("given placement palette > then below 640px the whole window, clear of the notch, the home bar and the mock banner; from 640px a centred box 12% down, at most 560px tall", async () => {
      const { dialog } = await openPage({
        placement: "palette",
        width: 640,
        closeLabel: "Close",
      });
      const scrim = dialog.parentElement as HTMLElement;
      expect(classesOf(scrim)).toEqual(
        expect.arrayContaining([
          "fixed",
          "inset-0",
          "bg-ggc-scrim/55",
          "items-stretch",
          "pt-[var(--app-top-inset,0px)]",
          "sm:items-start",
          "sm:p-4",
          "sm:pt-[calc(var(--app-top-inset,0px)+12dvh)]",
        ]),
      );
      // No gutter on a phone: it meets the window's edges.
      expect(classesOf(scrim)).not.toContain("p-4");
      expect(classesOf(dialog)).toEqual(
        expect.arrayContaining([
          "w-full",
          "h-full",
          "max-w-[640px]",
          "pt-[env(safe-area-inset-top,0px)]",
          "pb-[env(safe-area-inset-bottom,0px)]",
          "sm:h-auto",
          "sm:max-h-[min(560px,76dvh)]",
          "sm:rounded-ggc-2xl",
          "sm:pt-0",
          "sm:pb-0",
        ]),
      );
      // Square on a phone, never a rounded card floating in the window.
      expect(classesOf(dialog)).not.toContain("rounded-ggc-2xl");
      expect(dialog).toHaveAttribute("aria-modal", "true");
    });

    it("given placement palette > then its body fills what is left under the head, so a list inside scrolls and the head stays put", async () => {
      const { dialog } = await openPage({
        placement: "palette",
        closeLabel: "Close",
        body: <a href="/transactions">Transactions</a>,
      });
      const body = screen.getByRole("link", { name: "Transactions" })
        .parentElement as HTMLElement;
      expect(body.parentElement).toBe(dialog);
      expect(classesOf(body)).toEqual(
        expect.arrayContaining(["min-h-0", "flex-1"]),
      );
      const close = screen.getByRole("button", { name: "Close" });
      expect(body.contains(close)).toBe(false);
    });

    it("given placement palette > then the close icon is a 44px touch target below 640px", async () => {
      await openPage({ placement: "palette", closeLabel: "Close" });
      expect(classesOf(screen.getByRole("button", { name: "Close" }))).toEqual(
        expect.arrayContaining(["max-sm:min-h-11", "max-sm:min-w-11"]),
      );
    });

    it("given a press on the palette's scrim > then it closes, focus back on the opener; a press inside leaves it open", async () => {
      const onClose = vi.fn();
      const { user, opener, dialog } = await openPage({
        placement: "palette",
        onClose,
      });
      await user.click(dialog);
      expect(onClose).not.toHaveBeenCalled();
      await user.click(dialog.parentElement as HTMLElement);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(queryDialog()).toBeNull();
      expect(document.activeElement).toBe(opener);
    });
  });

  describe("focus moves in on open", () => {
    it("given a field > then opening moves focus to the body's first control, never to the close icon", async () => {
      await openPage({ closeLabel: "Close" });
      expect(tierName()).toHaveFocus();
    });

    it("given no field and an off button first > then focus goes to the first control that is on", async () => {
      await openPage({
        body: <p>842 members are on this tier.</p>,
        footer: (
          <>
            <button type="button" disabled>
              Delete tier
            </button>
            <button type="button">Cancel</button>
          </>
        ),
      });
      expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    });

    it("given initialFocus > then opening moves focus to the part it names instead of the body's first control", async () => {
      await openPage({
        initialFocus: () => screen.getByRole("button", { name: "Save tier" }),
      });
      expect(screen.getByRole("button", { name: "Save tier" })).toHaveFocus();
    });

    it.each([
      ["nothing", (): HTMLElement | null => null],
      [
        "a control that is off",
        (): HTMLElement | null =>
          screen.getByRole("button", { name: "Delete tier" }),
      ],
    ] as const)(
      "given initialFocus that names %s > then the body's first control takes focus, as with no initialFocus",
      async (_what, initialFocus) => {
        await openPage({
          initialFocus,
          footer: (
            <>
              <button type="button" disabled>
                Delete tier
              </button>
              <button type="button">Save tier</button>
            </>
          ),
        });
        expect(tierName()).toHaveFocus();
      },
    );

    it("given every control off > then focus rests on the dialog itself", () => {
      render(
        <Dialog
          title={TITLE}
          onClose={() => {}}
          footer={
            <button type="button" disabled>
              Save tier
            </button>
          }
        >
          <p>Nothing to change on this tier yet.</p>
        </Dialog>,
      );
      const dialog = theDialog();
      // A browser focuses a div only with a tabindex; happy-dom focuses any
      // div, so the attribute is checked here.
      expect(dialog).toHaveAttribute("tabindex", "-1");
      expect(document.activeElement).toBe(dialog);
    });
  });

  describe("Tab wraps and skips off and inert controls", () => {
    // An earlier step the page has made inert, and a Delete that is off.
    const body = (
      <>
        <div inert>
          <button type="button">Earlier step</button>
        </div>
        <label>
          Tier name
          <input />
        </label>
      </>
    );
    const footer = (
      <>
        <button type="button">Cancel</button>
        <button type="button">Save tier</button>
        <button type="button" disabled>
          Delete tier
        </button>
      </>
    );

    it("given Tab on the last control that is on > then focus wraps to the first, past the off Delete tier", async () => {
      const { user } = await openPage({ body, footer });
      const save = screen.getByRole("button", { name: "Save tier" });
      save.focus();
      expect(save).toHaveFocus();
      await user.tab();
      expect(tierName()).toHaveFocus();
    });

    it("given Shift+Tab on the first control that is on > then focus wraps to the last, past the inert Earlier step", async () => {
      const { user } = await openPage({ body, footer });
      expect(tierName()).toHaveFocus();
      await user.tab({ shift: true });
      expect(screen.getByRole("button", { name: "Save tier" })).toHaveFocus();
    });

    it("given focus on the dialog itself > then Tab enters at the first control and Shift+Tab at the last", async () => {
      const { user, dialog } = await openPage({ body, footer });
      dialog.focus();
      await user.tab();
      expect(tierName()).toHaveFocus();
      dialog.focus();
      await user.tab({ shift: true });
      expect(screen.getByRole("button", { name: "Save tier" })).toHaveFocus();
    });

    it("given focus dropped to the page body > then Tab brings it into the dialog at the first control, not to the page behind", async () => {
      const { user } = await openPage({ body, footer });
      // Save tier had focus last, so only Tab itself can put it on Tier name.
      screen.getByRole("button", { name: "Save tier" }).focus();
      (document.activeElement as HTMLElement).blur();
      expect(document.activeElement).toBe(document.body);
      await user.tab();
      expect(tierName()).toHaveFocus();
    });

    it("given a hidden input and parts taken out of the tab order (tabindex -1) > then focus on open and Tab skip them too", async () => {
      const { user } = await openPage({
        body: (
          <>
            <input type="hidden" name="tierId" value="tier_plus" />
            <h3 tabIndex={-1}>Tier details</h3>
            <label>
              Tier name
              <input />
            </label>
          </>
        ),
        footer: (
          <>
            <button type="button">Cancel</button>
            <button type="button">Save tier</button>
            <p tabIndex={-1}>Last saved 28/10/2026 · 14:05</p>
          </>
        ),
      });
      expect(tierName()).toHaveFocus();
      screen.getByRole("button", { name: "Save tier" }).focus();
      await user.tab();
      expect(tierName()).toHaveFocus();
    });

    it("given the last control inside a fieldset that is off > then Tab from the last control that is on wraps to the first, and Shift+Tab from the first lands on it", async () => {
      const { user } = await openPage({
        footer: (
          <>
            <button type="button">Cancel</button>
            <fieldset disabled>
              <button type="button">Save tier</button>
            </fieldset>
          </>
        ),
      });
      const cancel = screen.getByRole("button", { name: "Cancel" });
      cancel.focus();
      await user.tab();
      expect(tierName()).toHaveFocus();
      await user.tab({ shift: true });
      expect(cancel).toHaveFocus();
    });

    it("given a fieldset that is off with a tick box in its legend > then the tick box stays a stop: Tab reaches it and wraps from it past the fields that are off, and Shift+Tab from the first lands on it", async () => {
      const user = userEvent.setup();
      render(
        <Dialog title={TITLE} onClose={() => {}}>
          <label>
            Tier name
            <input />
          </label>
          <fieldset disabled>
            <legend>
              <label>
                <input type="checkbox" />
                Set an end date
              </label>
            </legend>
            <label>
              End date
              <input />
            </label>
          </fieldset>
        </Dialog>,
      );
      const tick = screen.getByRole("checkbox", { name: "Set an end date" });
      expect(tierName()).toHaveFocus();
      await user.tab();
      expect(tick).toHaveFocus();
      await user.tab();
      expect(tierName()).toHaveFocus();
      await user.tab({ shift: true });
      expect(tick).toHaveFocus();
    });

    it("given a link inside a fieldset that is off > then the link is still a stop, so Tab before it is left to the browser", () => {
      render(
        <Dialog title={TITLE} onClose={() => {}}>
          <label>
            Tier name
            <input />
          </label>
          <fieldset disabled>
            <label>
              End date
              <input />
            </label>
            <a href="#end-dates">How end dates work</a>
          </fieldset>
        </Dialog>,
      );
      expect(tierName()).toHaveFocus();
      // fireEvent returns true when no handler called preventDefault: the
      // browser moves focus on to the link, which a fieldset never turns off.
      expect(fireEvent.keyDown(tierName(), { key: "Tab" })).toBe(true);
    });

    it.each([
      ["display: none", { display: "none" }],
      ["visibility: hidden", { visibility: "hidden" }],
    ] as const)(
      "given the last control under %s > then Tab wraps past it, and Shift+Tab from the first lands on the last control that is shown",
      async (_how, style) => {
        const { user } = await openPage({
          footer: (
            <>
              <button type="button">Cancel</button>
              <button type="button">Save tier</button>
              <span style={style}>
                <button type="button">Delete tier</button>
              </span>
            </>
          ),
        });
        const save = screen.getByRole("button", { name: "Save tier" });
        save.focus();
        await user.tab();
        expect(tierName()).toHaveFocus();
        await user.tab({ shift: true });
        expect(save).toHaveFocus();
      },
    );

    it("given a browser without checkVisibility (Safari before 17.4) > then focus still moves in on open and Tab still wraps", async () => {
      const own = Object.getOwnPropertyDescriptor(
        Element.prototype,
        "checkVisibility",
      );
      Object.defineProperty(Element.prototype, "checkVisibility", {
        configurable: true,
        value: undefined,
      });
      try {
        const { user } = await openPage();
        expect(tierName()).toHaveFocus();
        screen.getByRole("button", { name: "Save tier" }).focus();
        await user.tab();
        expect(tierName()).toHaveFocus();
      } finally {
        if (own) {
          Object.defineProperty(Element.prototype, "checkVisibility", own);
        } else {
          Reflect.deleteProperty(Element.prototype, "checkVisibility");
        }
      }
    });

    it("given the dialog ends on a radio group with none ticked > then Tab reaches the group, Tab from a radio wraps past the rest of its group, and Shift+Tab from the first lands on the group's last radio", async () => {
      const user = userEvent.setup();
      render(
        <Dialog title={TITLE} onClose={() => {}}>
          <label>
            Tier name
            <input />
          </label>
          <label>
            <input type="radio" name="billing" />
            Monthly
          </label>
          <label>
            <input type="radio" name="billing" />
            Yearly
          </label>
        </Dialog>,
      );
      expect(tierName()).toHaveFocus();
      await user.tab();
      expect(screen.getByRole("radio", { name: "Monthly" })).toHaveFocus();
      await user.tab();
      expect(tierName()).toHaveFocus();
      await user.tab({ shift: true });
      expect(screen.getByRole("radio", { name: "Yearly" })).toHaveFocus();
    });

    it("given the dialog ends on a radio group with one ticked > then the ticked radio is the group's one stop: Shift+Tab from the first lands on it, and Tab from it wraps", async () => {
      const user = userEvent.setup();
      render(
        <Dialog title={TITLE} onClose={() => {}}>
          <label>
            Tier name
            <input />
          </label>
          <label>
            <input type="radio" name="billing" defaultChecked />
            Monthly
          </label>
          <label>
            <input type="radio" name="billing" />
            Yearly
          </label>
        </Dialog>,
      );
      const monthly = screen.getByRole("radio", { name: "Monthly" });
      expect(tierName()).toHaveFocus();
      await user.tab({ shift: true });
      expect(monthly).toHaveFocus();
      await user.tab();
      expect(tierName()).toHaveFocus();
    });

    it("given radios with no name > then each is a stop of its own, as in the browser", async () => {
      const user = userEvent.setup();
      render(
        <Dialog title={TITLE} onClose={() => {}}>
          <label>
            Tier name
            <input />
          </label>
          <label>
            <input type="radio" />
            Monthly
          </label>
          <label>
            <input type="radio" />
            Yearly
          </label>
        </Dialog>,
      );
      screen.getByRole("radio", { name: "Monthly" }).focus();
      await user.tab();
      expect(screen.getByRole("radio", { name: "Yearly" })).toHaveFocus();
    });

    // Stops a browser keeps besides form controls and links: the summary that
    // opens a details, an editing host, an iframe, and a media player with
    // controls. The dialog's own list had none of them, so at either end Tab
    // wrapped past them and they could not be reached by keyboard (review Low).
    it.each([
      [
        "a details' summary",
        (id: string) => (
          <details>
            <summary data-testid={id}>How tiers work</summary>
            <p>Members move up a tier as they earn.</p>
          </details>
        ),
      ],
      [
        "an editing host (contenteditable)",
        (id: string) => (
          <div
            data-testid={id}
            role="textbox"
            aria-label="Tier notes"
            contentEditable
            suppressContentEditableWarning
          />
        ),
      ],
      [
        "an iframe",
        (id: string) => <iframe data-testid={id} title="Tier preview" />,
      ],
      [
        "an audio player with controls",
        // A browser draws an audio element with controls; happy-dom draws
        // every audio element as display: none, so it is drawn here.
        (id: string) => (
          <audio
            data-testid={id}
            controls
            style={{ display: "inline-block" }}
          />
        ),
      ],
      [
        "a video player with controls",
        (id: string) => <video data-testid={id} controls />,
      ],
      [
        "a scroll box that holds no control (tabindex 0, as SideBySideCompare's)",
        (id: string) => (
          <div
            data-testid={id}
            tabIndex={0}
            role="region"
            aria-label="Tier history"
          >
            <table aria-label="Tier history">
              <tbody>
                <tr>
                  <td>GoGoPass Plus since 14/10/2026</td>
                </tr>
              </tbody>
            </table>
          </div>
        ),
      ],
    ] as const)(
      "given %s at either end > then focus on open, Shift+Tab and Tab land on it instead of wrapping past it",
      async (_what, stop) => {
        const user = userEvent.setup();
        render(
          <Dialog
            title={TITLE}
            onClose={() => {}}
            footer={
              <>
                <button type="button">Save tier</button>
                {stop("last")}
              </>
            }
          >
            {stop("first")}
            <label>
              Tier name
              <input />
            </label>
          </Dialog>,
        );
        expect(screen.getByTestId("first")).toHaveFocus();
        await user.tab({ shift: true });
        expect(screen.getByTestId("last")).toHaveFocus();
        await user.tab();
        expect(screen.getByTestId("first")).toHaveFocus();
      },
    );

    it.each([
      [
        "a summary that does not open its details (the second one)",
        <details open key="details">
          <summary tabIndex={-1}>How tiers work</summary>
          <summary>Read more</summary>
        </details>,
      ],
      [
        "a summary outside a details",
        <div key="div">
          <summary>How tiers work</summary>
        </div>,
      ],
      [
        "a part set to contenteditable false",
        <div key="div" contentEditable={false}>
          Tier notes
        </div>,
      ],
      [
        "an editable part inside an editing host",
        <div
          key="div"
          contentEditable
          suppressContentEditableWarning
          tabIndex={-1}
        >
          <p contentEditable suppressContentEditableWarning>
            Tier notes
          </p>
        </div>,
      ],
    ] as const)(
      "given %s last > then it is no stop: Tab from Save tier wraps to the first control",
      async (_what, tail) => {
        const { user } = await openPage({
          footer: (
            <>
              <button type="button">Save tier</button>
              {tail}
            </>
          ),
        });
        screen.getByRole("button", { name: "Save tier" }).focus();
        await user.tab();
        expect(tierName()).toHaveFocus();
      },
    );

    it("given every control off and focus dropped to the page body > then Tab brings focus to the dialog itself, not to the page behind", async () => {
      const user = userEvent.setup();
      render(
        <>
          <input type="search" aria-label="Search linked records" />
          <Dialog
            title={TITLE}
            onClose={() => {}}
            footer={
              <button type="button" disabled>
                Save tier
              </button>
            }
          >
            <p>Nothing to change on this tier yet.</p>
          </Dialog>
        </>,
      );
      const dialog = theDialog();
      expect(document.activeElement).toBe(dialog);
      dialog.blur();
      expect(document.activeElement).toBe(document.body);
      await user.tab();
      expect(document.activeElement).toBe(dialog);
    });
  });

  describe("Escape closes, except while busy", () => {
    it("given Escape > then onClose runs once before the page sees the key, so a side panel behind stays open", async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      const onPanelClose = vi.fn();
      render(
        <DetailPanel open title="GoGoPass Plus" onClose={onPanelClose}>
          <Page onClose={onClose} />
        </DetailPanel>,
      );
      await user.click(screen.getByRole("button", { name: "Edit tier" }));
      expect(queryDialog()).not.toBeNull();
      await user.keyboard("{Escape}");
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onPanelClose).not.toHaveBeenCalled();
      expect(queryDialog()).toBeNull();
      // The closed dialog left no Escape handler behind: the next is the panel's.
      await user.keyboard("{Escape}");
      expect(onPanelClose).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("given Escape while busy > then nothing closes, and the page behind still never sees the key", () => {
      const onClose = vi.fn();
      render(
        <Dialog title={TITLE} busy onClose={onClose}>
          <p>Saving the tier</p>
        </Dialog>,
      );
      // fireEvent returns false when a handler called preventDefault.
      expect(fireEvent.keyDown(theDialog(), { key: "Escape" })).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
      expect(queryDialog()).not.toBeNull();
    });
  });

  describe("focus stays inside while busy", () => {
    /** A dialog whose Save turns every control off, as a page's save does. */
    function SavingPage() {
      const [busy, setBusy] = useState(false);
      return (
        <>
          <input type="search" aria-label="Search linked records" />
          <Dialog
            title={TITLE}
            busy={busy}
            onClose={() => {}}
            footer={
              <>
                <button type="button" disabled={busy}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setBusy(true)}
                >
                  Save tier
                </button>
              </>
            }
          >
            <label>
              Tier name
              <input disabled={busy} />
            </label>
          </Dialog>
        </>
      );
    }

    it("given a save that turns every control off > then focus rests on the dialog, Tab keeps it there, and a move behind comes back to it", async () => {
      const user = userEvent.setup();
      render(<SavingPage />);
      const save = screen.getByRole("button", { name: "Save tier" });
      await user.click(save);
      expect(save).toBeDisabled();
      const dialog = theDialog();
      expect(dialog).toHaveAttribute("aria-busy", "true");
      expect(document.activeElement).toBe(dialog);
      await user.tab();
      expect(document.activeElement).toBe(dialog);
      await user.tab({ shift: true });
      expect(document.activeElement).toBe(dialog);
      // Tab never even starts to move: its default is held while nothing is on.
      expect(fireEvent.keyDown(dialog, { key: "Tab" })).toBe(false);
      searchBox().focus();
      expect(document.activeElement).toBe(dialog);
    });

    it("given busy with a control the page leaves on (a copy button) > then Tab and Shift+Tab still keep focus on the dialog until the action ends", async () => {
      const user = userEvent.setup();
      const copy = <button type="button">Copy user ID</button>;
      const view = render(
        <Dialog title={TITLE} busy onClose={() => {}}>
          {copy}
        </Dialog>,
      );
      const dialog = theDialog();
      expect(document.activeElement).toBe(dialog);
      await user.tab();
      expect(document.activeElement).toBe(dialog);
      await user.tab({ shift: true });
      expect(document.activeElement).toBe(dialog);
      // The action ended: Tab moves on to the control again.
      view.rerender(
        <Dialog title={TITLE} onClose={() => {}}>
          {copy}
        </Dialog>,
      );
      await user.tab();
      expect(
        screen.getByRole("button", { name: "Copy user ID" }),
      ).toHaveFocus();
    });
  });

  describe("a closed dialog leaves nothing behind", () => {
    it("given Cancel > then the two listeners it put on the page come off, so nothing keeps the closed dialog reachable", async () => {
      const user = userEvent.setup();
      render(<Page />);
      const added = vi.spyOn(document, "addEventListener");
      const removed = vi.spyOn(document, "removeEventListener");
      try {
        await user.click(screen.getByRole("button", { name: "Edit tier" }));
        const ours = added.mock.calls.filter(
          ([type, , options]) =>
            (type === "keydown" || type === "focusin") && options === true,
        );
        expect(ours.map(([type]) => type).sort()).toEqual([
          "focusin",
          "keydown",
        ]);
        expect(removed).not.toHaveBeenCalledWith(
          expect.anything(),
          ours[0]?.[1],
          true,
        );
        await user.click(screen.getByRole("button", { name: "Cancel" }));
        expect(queryDialog()).toBeNull();
        for (const [type, listener] of ours) {
          expect(removed).toHaveBeenCalledWith(type, listener, true);
        }
      } finally {
        added.mockRestore();
        removed.mockRestore();
      }
    });
  });

  describe("focus goes back to the opener or returnFocus on close", () => {
    it("given Cancel > then focus goes back to the opener, and the page can take focus again", async () => {
      const { user, opener } = await openPage();
      expect(tierName()).toHaveFocus();
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(queryDialog()).toBeNull();
      expect(opener).toHaveFocus();
      // The closed dialog took its focus guard with it.
      searchBox().focus();
      expect(searchBox()).toHaveFocus();
    });

    it("given a field that takes focus itself as the dialog opens (autoFocus) > then closing still puts focus back on the opener", async () => {
      const { user, opener } = await openPage({
        body: (
          <label>
            Tier name
            <input autoFocus />
          </label>
        ),
      });
      expect(tierName()).toHaveFocus();
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(queryDialog()).toBeNull();
      expect(opener).toHaveFocus();
    });

    it("given a dialog that opens with nothing focused (shown when a reply lands) > then closing puts focus on returnFocus, not the page body", () => {
      function KeysPage({ open }: { open: boolean }) {
        const headingRef = useRef<HTMLHeadingElement>(null);
        return (
          <>
            <h1 ref={headingRef} tabIndex={-1}>
              Partner keys
            </h1>
            {open ? (
              <Dialog
                title={TITLE}
                onClose={() => {}}
                returnFocus={() => headingRef.current}
              >
                <p>842 members are on this tier.</p>
              </Dialog>
            ) : null}
          </>
        );
      }
      (document.activeElement as HTMLElement | null)?.blur();
      expect(document.activeElement).toBe(document.body);
      const view = render(<KeysPage open />);
      expect(document.activeElement).toBe(theDialog());
      view.rerender(<KeysPage open={false} />);
      expect(queryDialog()).toBeNull();
      expect(
        screen.getByRole("heading", { name: "Partner keys" }),
      ).toHaveFocus();
    });

    /**
     * The page's fallback is its heading. The opener either leaves the page
     * while the dialog is open (TermsDialog's 1C bar hides its Save) or is
     * turned off by what the dialog did.
     */
    function FallbackPage({ opener }: { opener: "leaves" | "turns off" }) {
      const [open, setOpen] = useState(false);
      const [used, setUsed] = useState(false);
      const headingRef = useRef<HTMLHeadingElement>(null);
      const close = () => {
        setUsed(true);
        setOpen(false);
      };
      return (
        <>
          <h1 ref={headingRef} tabIndex={-1}>
            Terms by category
          </h1>
          {opener === "leaves" && open ? null : (
            <button
              type="button"
              disabled={opener === "turns off" && used}
              onClick={() => setOpen(true)}
            >
              Edit terms
            </button>
          )}
          {open ? (
            <Dialog
              title={TITLE}
              onClose={close}
              returnFocus={() => headingRef.current}
              footer={
                <button type="button" onClick={close}>
                  Save terms
                </button>
              }
            >
              <label>
                Tier name
                <input />
              </label>
            </Dialog>
          ) : null}
        </>
      );
    }

    it.each(["leaves", "turns off"] as const)(
      "given an opener that %s > then closing puts focus on returnFocus, not the page body",
      async (opener) => {
        const user = userEvent.setup();
        render(<FallbackPage opener={opener} />);
        await user.click(screen.getByRole("button", { name: "Edit terms" }));
        expect(tierName()).toHaveFocus();
        await user.click(screen.getByRole("button", { name: "Save terms" }));
        expect(queryDialog()).toBeNull();
        expect(
          screen.getByRole("heading", { name: "Terms by category" }),
        ).toHaveFocus();
      },
    );

    it("given returnFocus and an opener that can still take focus > then closing puts focus on the opener, and returnFocus is not even asked", async () => {
      const returnFocus = vi.fn(() => searchBox());
      const { user, opener } = await openPage({ returnFocus });
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(queryDialog()).toBeNull();
      expect(opener).toHaveFocus();
      expect(returnFocus).not.toHaveBeenCalled();
    });

    it("given closeFocus naming a part > then closing puts focus there instead of the opener (the frame's sheet after a link in it is followed, #5707 review L2)", async () => {
      const returnFocus = vi.fn(() => null);
      const { user, opener } = await openPage({
        closeFocus: () => searchBox(),
        returnFocus,
      });
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(queryDialog()).toBeNull();
      expect(searchBox()).toHaveFocus();
      expect(opener).not.toHaveFocus();
      expect(returnFocus).not.toHaveBeenCalled();
    });

    it.each([
      ["names nothing", () => null],
      [
        "names a part that has left the page",
        () => document.createElement("button"),
      ],
    ])(
      "given closeFocus that %s > then closing puts focus back on the opener as usual",
      async (_case, closeFocus) => {
        const { user, opener } = await openPage({ closeFocus });
        await user.click(screen.getByRole("button", { name: "Cancel" }));
        expect(queryDialog()).toBeNull();
        expect(opener).toHaveFocus();
      },
    );

    it.each([
      ["a field", false],
      ["the dialog itself, after a save turned it busy", true],
    ] as const)(
      "given the dialog drawn anew while open (a new key) with focus on %s > then closing puts focus back on the opener, not the page body",
      async (_where, savedFirst) => {
        const user = userEvent.setup();
        const view = render(<Page drawKey="first" />);
        const opener = screen.getByRole("button", { name: "Edit tier" });
        await user.click(opener);
        const first = theDialog();
        if (savedFirst) {
          view.rerender(<Page drawKey="first" busy />);
          expect(document.activeElement).toBe(first);
        } else {
          expect(tierName()).toHaveFocus();
        }
        // A read changes what the dialog says, so the page draws it anew. The
        // new dialog first renders while focus is still in the old one.
        view.rerender(<Page drawKey="second" />);
        expect(first.isConnected).toBe(false);
        expect(theDialog().contains(document.activeElement)).toBe(true);
        await user.click(screen.getByRole("button", { name: "Cancel" }));
        expect(queryDialog()).toBeNull();
        expect(opener).toHaveFocus();
      },
    );
  });

  describe("a focus move behind the dialog is pulled back inside (#5309)", () => {
    it("given focus moved to the search box behind > then it comes back to the control that had it", async () => {
      const { user } = await openPage();
      await user.type(tierName(), "Plus");
      searchBox().focus();
      expect(tierName()).toHaveFocus();
      const save = screen.getByRole("button", { name: "Save tier" });
      save.focus();
      searchBox().focus();
      expect(save).toHaveFocus();
    });

    it("given the control that had focus has left the dialog > then a move behind comes back to the dialog itself", async () => {
      const user = userEvent.setup();
      const view = render(<Page />);
      await user.click(screen.getByRole("button", { name: "Edit tier" }));
      expect(tierName()).toHaveFocus();
      // A read again draws a waiting line in place of the field that had focus.
      view.rerender(
        <Page body={<p>Checking the current state of Thailand…</p>} />,
      );
      searchBox().focus();
      expect(document.activeElement).toBe(theDialog());
    });

    /** Delete tier, inside the tier dialog, opens a second dialog on top. */
    function StackedPage({ tierBusy = false }: { tierBusy?: boolean }) {
      const [tier, setTier] = useState(false);
      const [question, setQuestion] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setTier(true)}>
            Edit tier
          </button>
          <input type="search" aria-label="Search linked records" />
          {tier ? (
            <Dialog
              title={TITLE}
              busy={tierBusy}
              onClose={() => setTier(false)}
              footer={
                <button type="button" onClick={() => setQuestion(true)}>
                  Delete tier
                </button>
              }
            >
              <label>
                Tier name
                <input />
              </label>
              {question ? (
                <Dialog
                  title="Delete GoGoPass Plus?"
                  onClose={() => setQuestion(false)}
                  footer={
                    <button type="button" onClick={() => setQuestion(false)}>
                      Keep the tier
                    </button>
                  }
                >
                  <p>Members on it move to the base tier.</p>
                </Dialog>
              ) : null}
            </Dialog>
          ) : null}
        </>
      );
    }

    it("given a second dialog on top > then only the top one keeps focus and hears Tab and Escape; the one under it takes over again once the top one closes", async () => {
      const user = userEvent.setup();
      render(<StackedPage />);
      await user.click(screen.getByRole("button", { name: "Edit tier" }));
      const deleteTier = screen.getByRole("button", { name: "Delete tier" });
      await user.click(deleteTier);
      const keep = screen.getByRole("button", { name: "Keep the tier" });
      // The tier dialog under it never pulls focus back from the top one.
      expect(keep).toHaveFocus();
      searchBox().focus();
      expect(keep).toHaveFocus();
      await user.tab();
      expect(keep).toHaveFocus();
      // Escape closes the top dialog only.
      await user.keyboard("{Escape}");
      expect(queryDialog("Delete GoGoPass Plus?")).toBeNull();
      expect(queryDialog()).not.toBeNull();
      expect(deleteTier).toHaveFocus();
      // The tier dialog is the top one again: a move behind comes back to it.
      searchBox().focus();
      expect(deleteTier).toHaveFocus();
    });

    it("given the dialog under the top one turns busy > then focus stays on the top one's control, which never even loses it for a moment", async () => {
      const user = userEvent.setup();
      const view = render(<StackedPage />);
      await user.click(screen.getByRole("button", { name: "Edit tier" }));
      await user.click(screen.getByRole("button", { name: "Delete tier" }));
      const keep = screen.getByRole("button", { name: "Keep the tier" });
      expect(keep).toHaveFocus();
      const blurred = vi.fn();
      keep.addEventListener("blur", blurred);
      view.rerender(<StackedPage tierBusy />);
      expect(keep).toHaveFocus();
      expect(blurred).not.toHaveBeenCalled();
    });
  });
});

/**
 * #5709 M2: inside the frame's MotionRoot, once motion has loaded, the scrim
 * fades in and the dialog rises from 96% to 100% (a sheet rises), with focus
 * already inside on the first frame. A page that wraps the dialog in
 * AnimatePresence gets the exit too, and the leaving dialog lets go of focus,
 * keys and presses at once, so nothing waits on the motion.
 */
describe("motion (#5709 M2)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * The page with its dialog in AnimatePresence, keyed by opening as the
   * Dialog asks, and the answer line a save leaves. With `dropOpener`, the
   * save also takes the Edit tier button off the page.
   */
  function PresencePage({
    onClose,
    dropOpener = false,
    ...props
  }: Partial<Omit<DialogProps, "children" | "onClose">> & {
    onClose?: () => void;
    dropOpener?: boolean;
  }) {
    const [opening, setOpening] = useState(0);
    const [open, setOpen] = useState(false);
    const [answer, setAnswer] = useState("");
    const close = () => {
      onClose?.();
      setOpen(false);
    };
    return (
      <>
        {dropOpener && answer ? null : (
          <button
            type="button"
            onClick={() => {
              setOpening((n) => n + 1);
              setOpen(true);
            }}
          >
            Edit tier
          </button>
        )}
        <input type="search" aria-label="Search linked records" />
        {answer ? <p role="status">{answer}</p> : null}
        <AnimatePresence>
          {open ? (
            <Dialog
              key={opening}
              title={TITLE}
              {...props}
              onClose={close}
              footer={
                <>
                  <button type="button" onClick={close}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setAnswer("Saved GoGoPass Plus.");
                    }}
                  >
                    Save tier
                  </button>
                </>
              }
            >
              <label>
                Tier name
                <input />
              </label>
            </Dialog>
          ) : null}
        </AnimatePresence>
      </>
    );
  }

  /**
   * Renders the page in a loaded MotionRoot and opens the dialog from its
   * focused button in one go, before any frame of motion has run.
   */
  async function openInMotion(page: ReactNode = <Page />) {
    render(
      <MotionRoot>
        <MotionReadyProbe />
        {page}
      </MotionRoot>,
    );
    await waitForMotion();
    const opener = screen.getByRole("button", { name: "Edit tier" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = theDialog();
    return { opener, dialog, scrim: dialog.parentElement as HTMLElement };
  }

  it("given a dialog opening > then the scrim fades in from nothing and the dialog rises from 96%, with focus on its first field from the first frame", async () => {
    vi.mocked(surfaceMotionProps).mockClear();
    const { dialog, scrim } = await openInMotion();
    // The full fade for the scrim, never the reduced one.
    expect(vi.mocked(surfaceMotionProps).mock.calls).toContainEqual([
      "scrim",
      false,
    ]);
    expect(vi.mocked(surfaceMotionProps).mock.calls).not.toContainEqual([
      "scrim",
      true,
    ]);
    expect(tierName()).toHaveFocus();
    expect(scrim.style.opacity).toBe("0");
    expect(dialog.style.transform).toBe("translateY(6%) scale(0.96)");
    await waitFor(
      () => {
        expect(scrim.style.opacity).toBe("1");
        expect(dialog.style.transform).toBe("none");
      },
      { timeout: 5000 },
    );
    expect(tierName()).toHaveFocus();
  });

  it("given reduced motion > then a fade only: the scrim fades and the dialog never scales", async () => {
    stubMedia({ reduced: true });
    vi.mocked(surfaceMotionProps).mockClear();
    const { dialog, scrim } = await openInMotion();
    // The scrim takes the reduced fade (duration-micro, linear), never the
    // full 280 ms ease-enter one (mutant R5).
    expect(vi.mocked(surfaceMotionProps).mock.calls).toContainEqual([
      "scrim",
      true,
    ]);
    expect(vi.mocked(surfaceMotionProps).mock.calls).not.toContainEqual([
      "scrim",
      false,
    ]);
    expect(scrim.style.opacity).toBe("0");
    expect(dialog.style.transform).toBe("");
    await waitFor(() => expect(scrim.style.opacity).toBe("1"), {
      timeout: 5000,
    });
    expect(dialog.style.transform).toBe("");
  });

  it("given a sheet on a phone > then it rises from the bottom edge", async () => {
    stubMedia({ wide: false });
    const { dialog } = await openInMotion(
      <Page placement="sheet" closeLabel="Close" />,
    );
    expect(dialog.style.transform).toBe("translateY(100%)");
    await waitFor(() => expect(dialog.style.transform).toBe("none"), {
      timeout: 5000,
    });
  });

  it("given a sheet from 768px > then it slides in from its start edge", async () => {
    stubMedia({ wide: true });
    const { dialog } = await openInMotion(
      <Page placement="sheet" closeLabel="Close" />,
    );
    expect(dialog.style.transform).toBe("translateX(-100%)");
  });

  it("given a motion root still loading > then a dialog opened now is drawn in place, never held at a first frame", () => {
    render(
      <MotionRoot>
        <Dialog title={TITLE} onClose={() => {}}>
          <p>Body</p>
        </Dialog>
      </MotionRoot>,
    );
    const dialog = theDialog();
    expect(dialog.getAttribute("style")).toBeNull();
    expect(dialog.parentElement?.getAttribute("style")).toBeNull();
  });

  it("given no motion root (a page outside the frame) > then the dialog draws as before, with no motion on it", async () => {
    const { dialog } = await openPage();
    expect(dialog.getAttribute("style")).toBeNull();
    expect(dialog.parentElement?.getAttribute("style")).toBeNull();
  });

  it("given a dialog in AnimatePresence closed by Cancel > then focus is back on the opener at once, the leaving dialog is inert and hidden from assistive tech, lets focus go elsewhere, ignores Escape, and is gone once it has faded", async () => {
    const onClose = vi.fn();
    const { opener, dialog, scrim } = await openInMotion(
      <PresencePage onClose={onClose} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(opener).toHaveFocus();
    expect(dialog.isConnected).toBe(true);
    expect(scrim.hasAttribute("inert")).toBe(true);
    expect(scrim.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();

    // The leaving dialog no longer pulls focus back, nor hears Escape.
    searchBox().focus();
    expect(searchBox()).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(dialog.isConnected).toBe(false), {
      timeout: 5000,
    });
  });

  it("given a save that closes the dialog and leaves an answer > then the answer is on the page while the dialog is still leaving", async () => {
    const { dialog } = await openInMotion(<PresencePage />);
    fireEvent.click(screen.getByRole("button", { name: "Save tier" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Saved GoGoPass Plus.",
    );
    expect(dialog.isConnected).toBe(true);
    await waitFor(() => expect(dialog.isConnected).toBe(false), {
      timeout: 5000,
    });
  });

  it("given a save that takes its opener off the page, with no returnFocus > then focus leaves the fading dialog for the page body at once, where the page can take it, as when the dialog left at once", async () => {
    const { dialog } = await openInMotion(<PresencePage dropOpener />);
    const save = screen.getByRole("button", { name: "Save tier" });
    save.focus();
    fireEvent.click(save);
    expect(dialog.isConnected).toBe(true);
    expect(document.activeElement).toBe(document.body);
  });

  it("given a dialog opened again while the last one leaves > then the new one starts fresh with focus inside and hears Escape, and the leaving one stays inert", async () => {
    const onClose = vi.fn();
    const { opener, dialog: leaving } = await openInMotion(
      <PresencePage onClose={onClose} />,
    );
    fireEvent.change(tierName(), { target: { value: "Plus" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(opener).toHaveFocus();
    fireEvent.click(opener);
    const dialog = theDialog();
    expect(dialog).not.toBe(leaving);
    expect(leaving.isConnected).toBe(true);
    expect(leaving.parentElement?.hasAttribute("inert")).toBe(true);
    expect(dialog.parentElement?.hasAttribute("inert")).toBe(false);
    expect(tierName()).toHaveFocus();
    expect(tierName()).toHaveValue("");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(opener).toHaveFocus();
  });
});
