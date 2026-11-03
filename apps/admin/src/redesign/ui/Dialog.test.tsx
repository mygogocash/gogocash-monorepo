// @vitest-environment happy-dom
/**
 * The Dialog card (#5210): the kit's one modal shell, which ConfirmDialog and
 * KeyShownOnce are drawn in and a page puts its form inside. One block per
 * rule: the portal, the scrim and the title; focus moves in on open; Tab wraps
 * and skips off and inert controls; Escape closes except while busy; focus
 * stays inside while busy; focus goes back to the opener or `returnFocus` on
 * close; and a focus move behind the dialog (Cmd/Ctrl+K, a script) is pulled
 * back inside, for the top dialog only (#5309 item 1).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import DetailPanel from "./DetailPanel";
import Dialog, { type DialogProps } from "./Dialog";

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
};

/**
 * A page with the button that opens the dialog and, behind it, the frame's
 * search box. The dialog holds a field; its footer has Cancel and Save tier.
 */
function Page({ body, footer, onClose, ...props }: PageProps) {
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
      for (const name of ["fixed", "inset-0", "bg-ggc-ink/55"]) {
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

    /** Delete tier, inside the tier dialog, opens a second dialog on top. */
    function StackedPage() {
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
  });
});
