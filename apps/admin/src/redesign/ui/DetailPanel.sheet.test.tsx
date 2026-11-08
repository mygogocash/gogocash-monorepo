// @vitest-environment happy-dom
/**
 * #5707 S10: below 768px the side panel opens as a full-screen sheet with a
 * Back button. The list behind is inert and focus stays in the sheet; Back and
 * Escape close it and focus returns to the row that opened it. From 768px it
 * is the side panel it always was.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PHONE_WIDTH, stubViewportWidth } from "../testing/narrowViewport";
import DetailPanel from "./DetailPanel";
import DetailPanelDock, { DetailPanelLayer } from "./DetailPanelDock";
import { pressedControl } from "./DetailPanelSheet";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const TITLES: Record<string, string> = {
  a: "Shopee TH · 1,290.00 THB",
  b: "Lazada TH · 860.00 THB",
};

/** The sheet's Back: the word "Back" first, then where it goes (review L4). */
const BACK = "Back to the list";

/** Opens a record from a control that is not a button (review X2). */
function openOn(open: () => void) {
  return {
    onClick: open,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === "Enter") open();
    },
  };
}

/**
 * A framed list page in miniature, laid out as AdminFrame lays it out: the
 * Skip link, the rail, `main` (the top bar over the list, with the panel in
 * its dock) and the phone dock. It renders as a fragment, so the test's
 * container, a child of the body, plays the frame's root, as AdminFrame's
 * root is in the app: the sheet's walk must reach the parts beside `main`
 * too (review X10).
 */
function FramedList({
  openId: controlledId,
  lockedPart = false,
  syncOpen = false,
}: {
  /** Opens the panel from outside, with no press: a deep link. */
  openId?: string | null;
  /** A part of the page that is inert of its own accord. */
  lockedPart?: boolean;
  /**
   * The row's handler renders the panel inside the click, as React does in
   * a browser, where a click's update renders in a microtask that runs as
   * soon as React's own listener returns, before any later listener.
   */
  syncOpen?: boolean;
}) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const openId = controlledId === undefined ? pickedId : controlledId;
  const pick = (id: string) =>
    syncOpen ? flushSync(() => setPickedId(id)) : setPickedId(id);
  return (
    <>
      <a href="#page">Skip to content</a>
      <nav data-testid="rail" aria-label="Sections">
        <button type="button">Money</button>
      </nav>
      <main id="page" data-testid="main">
        <header data-testid="top-bar">
          <button type="button">Search</button>
        </header>
        <DetailPanelLayer>
          <div data-testid="list">
            <button type="button">Sort by date</button>
            <button type="button" onClick={() => pick("a")}>
              Review Shopee
            </button>
            <button type="button" onClick={() => pick("b")}>
              <span data-testid="row-icon" aria-hidden="true">
                &gt;
              </span>
              Review Lazada
            </button>
            <a
              href="#claim-a"
              onClick={(event) => {
                event.preventDefault();
                pick("a");
              }}
            >
              Open Shopee claim
            </a>
            <div role="button" tabIndex={0} {...openOn(() => pick("a"))}>
              Shopee row
            </div>
            <div tabIndex={0} {...openOn(() => pick("b"))}>
              Lazada card
            </div>
          </div>
          {/* Beside the list, so the sheet's walk meets it on its way up. */}
          {lockedPart ? (
            <div data-testid="locked" inert>
              <button type="button">Locked</button>
            </div>
          ) : null}
          <DetailPanelDock>
            <DetailPanel
              open={openId !== null}
              recordId={openId ?? undefined}
              title={openId ? TITLES[openId] : ""}
              closeLabel="Close claim"
              onClose={() => setPickedId(null)}
              footer={<button type="button">Approve</button>}
            >
              <button type="button">Add note</button>
              <textarea aria-label="Note" />
            </DetailPanel>
          </DetailPanelDock>
        </DetailPanelLayer>
      </main>
      <nav data-testid="dock">
        <button type="button">More</button>
      </nav>
    </>
  );
}

/**
 * A part drawn straight at the body, beside the page's root, as a Dialog or a
 * Toast is. Removed after the test.
 */
function addBodyPart(): HTMLElement {
  const part = document.createElement("div");
  part.dataset.testid = "body-part";
  part.innerHTML = '<button type="button">Undo</button>';
  document.body.append(part);
  return part;
}

const FOCUSABLE = "button, a[href], input, select, textarea, [tabindex]";

/** Every control outside the sheet that is not under an inert part. */
function liveControlsBehind(sheet: HTMLElement): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE))
    .filter((node) => !sheet.contains(node) && !node.closest("[inert]"))
    .map((node) => node.textContent || node.getAttribute("aria-label") || "");
}

describe("DetailPanel below 768px: a full-screen sheet (#5707 S10)", () => {
  it.each([PHONE_WIDTH, 767])(
    "given a window %ipx wide > when a row opens the panel > then it is a modal sheet named by its title, with a 44px Back in place of the close icon and focus inside",
    async (width) => {
      stubViewportWidth(width);
      const user = userEvent.setup();
      render(<FramedList />);

      await user.click(screen.getByRole("button", { name: "Review Shopee" }));

      const sheet = screen.getByRole("dialog", { name: TITLES.a });
      expect(sheet).toHaveAttribute("aria-modal", "true");
      expect(sheet).toHaveFocus();
      const back = within(sheet).getByRole("button", { name: BACK });
      // The visible word starts the name, so voice control finds it (label in name).
      expect(back.textContent).toBe("Back");
      // The phone touch target (#5707 standard): 44px both ways.
      expect(back.className.split(/\s+/)).toEqual(
        expect.arrayContaining(["min-h-11", "min-w-11"]),
      );
      expect(
        within(sheet).queryByRole("button", { name: "Close claim" }),
      ).toBeNull();
    },
  );

  it("given a phone > when the sheet is open > then the list, the top bar, the rail, the Skip link and the dock behind it are inert, and nothing in the sheet is", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    const { container } = render(<FramedList />);

    await user.click(screen.getByRole("button", { name: "Review Shopee" }));

    const sheet = screen.getByRole("dialog");
    for (const part of ["list", "top-bar", "rail", "dock"]) {
      expect(screen.getByTestId(part).closest("[inert]"), part).not.toBeNull();
    }
    expect(
      screen.getByRole("link", { name: "Skip to content" }).closest("[inert]"),
    ).not.toBeNull();
    // The walk stops below the frame's root: the root itself stays live.
    expect(container.closest("[inert]")).toBeNull();
    expect(sheet.closest("[inert]")).toBeNull();
    // Focus stays in the sheet: no control behind it can take focus.
    expect(liveControlsBehind(sheet)).toEqual([]);
    const row = screen.getByRole("button", { name: "Review Lazada" });
    row.focus();
    expect(row).not.toHaveFocus();
    // Tab moves through the sheet's own controls, Back first.
    await user.tab();
    expect(within(sheet).getByRole("button", { name: BACK })).toHaveFocus();
    await user.tab();
    expect(
      within(sheet).getByRole("button", { name: "Add note" }),
    ).toHaveFocus();
  });

  it("given a phone > when Back is pressed > then the sheet closes, nothing behind stays inert, and focus is back on the row that opened it", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    render(<FramedList />);
    const row = screen.getByRole("button", { name: "Review Lazada" });

    await user.click(row);
    await user.click(screen.getByRole("button", { name: BACK }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[inert]")).toBeNull();
    expect(row).toHaveFocus();
  });

  it("given a phone > when Escape is pressed > then the sheet closes and focus is back on the row that opened it", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    render(<FramedList />);
    const row = screen.getByRole("button", { name: "Review Shopee" });

    await user.click(row);
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[inert]")).toBeNull();
    expect(row).toHaveFocus();
  });

  it("given a tap that never focuses the row (Safari) > when Back is pressed > then focus still lands on the row that was tapped", () => {
    stubViewportWidth(PHONE_WIDTH);
    render(<FramedList />);
    const row = screen.getByRole("button", { name: "Review Lazada" });

    // fireEvent.click presses without moving focus, as a tap in Safari does.
    fireEvent.click(row);
    expect(screen.getByRole("dialog")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: BACK }));

    expect(row).toHaveFocus();
  });

  it("given a Safari tap on a row whose panel renders inside the click, as a browser renders it > when Back is pressed > then focus lands on the row: the press is noted before the page's own handler runs (review X3)", () => {
    stubViewportWidth(PHONE_WIDTH);
    render(<FramedList syncOpen />);
    const row = screen.getByRole("button", { name: "Review Shopee" });

    fireEvent.click(row);
    expect(screen.getByRole("dialog")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: BACK }));

    expect(row).toHaveFocus();
  });

  it.each([
    ["a link", () => screen.getByRole("link", { name: "Open Shopee claim" })],
    [
      "a role=button row",
      () => screen.getByRole("button", { name: "Shopee row" }),
    ],
    ["a card that only takes focus", () => screen.getByText("Lazada card")],
    [
      "the icon inside a row button",
      () => screen.getByTestId("row-icon"),
      () => screen.getByRole("button", { name: /Review Lazada/ }),
    ],
  ])(
    "given a Safari tap on %s > when Back is pressed > then focus lands on the control that opened the sheet (review X2)",
    (_kind, target, opener = target) => {
      stubViewportWidth(PHONE_WIDTH);
      render(<FramedList />);

      fireEvent.click(target());
      expect(screen.getByRole("dialog")).toHaveFocus();
      fireEvent.click(screen.getByRole("button", { name: BACK }));

      expect(opener()).toHaveFocus();
    },
  );

  it("given a control pressed earlier, in another task > when the panel opens with no press (a deep link) > then that control is not taken for its opener", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const { rerender } = render(<FramedList openId={null} />);
    const sort = screen.getByRole("button", { name: "Sort by date" });
    fireEvent.click(sort);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    rerender(<FramedList openId="a" />);
    expect(screen.getByRole("dialog")).toHaveFocus();
    rerender(<FramedList openId={null} />);

    expect(sort).not.toHaveFocus();
  });

  it("given a pressed control that leaves the page in the same task > then it is no longer offered as the opener (review X1)", () => {
    const row = document.createElement("button");
    row.type = "button";
    row.textContent = "Review Shopee";
    document.body.append(row);
    try {
      fireEvent.click(row);
      expect(pressedControl()).toBe(row);

      row.remove();

      expect(pressedControl()).toBeNull();
    } finally {
      row.remove();
    }
  });

  it("given a part drawn at the body (a dialog or a toast) > when the sheet is open > then it stays live", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    const bodyPart = addBodyPart();
    try {
      const { container } = render(<FramedList />);

      await user.click(screen.getByRole("button", { name: "Review Shopee" }));

      expect(bodyPart.closest("[inert]")).toBeNull();
      expect(container.closest("[inert]")).toBeNull();
    } finally {
      bodyPart.remove();
    }
  });

  it("given a part the page made inert itself > when the sheet closes > then it is still inert", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    render(<FramedList lockedPart />);

    await user.click(screen.getByRole("button", { name: "Review Shopee" }));
    await user.click(screen.getByRole("button", { name: BACK }));

    expect(screen.getByTestId("locked")).toHaveAttribute("inert");
    expect(screen.getByTestId("list").closest("[inert]")).toBeNull();
  });

  it("given a window from 768px > when a row opens the panel > then it is the side panel as before: the close icon, no Back, not modal, and the list stays live", async () => {
    stubViewportWidth(768);
    const user = userEvent.setup();
    render(<FramedList />);

    await user.click(screen.getByRole("button", { name: "Review Shopee" }));

    const panel = screen.getByRole("dialog", { name: TITLES.a });
    expect(panel).not.toHaveAttribute("aria-modal");
    expect(within(panel).getByRole("button", { name: "Close claim" })).toBe(
      within(panel).getAllByRole("button")[0],
    );
    expect(within(panel).queryByRole("button", { name: /^Back/ })).toBeNull();
    expect(document.querySelector("[inert]")).toBeNull();
    // A second row still opens straight from the list.
    await user.click(screen.getByRole("button", { name: "Review Lazada" }));
    expect(screen.getByRole("dialog", { name: TITLES.b })).toHaveFocus();
  });

  it("given the panel open from 768px > when the window narrows past 768px with focus in the list > then the sheet takes hold and focus moves into it; widened again, the list is live and the close icon is back", async () => {
    const viewport = stubViewportWidth(1024);
    const user = userEvent.setup();
    render(<FramedList />);
    const row = screen.getByRole("button", { name: "Review Shopee" });
    await user.click(row);
    const sort = screen.getByRole("button", { name: "Sort by date" });
    sort.focus();
    expect(sort).toHaveFocus();

    act(() => viewport.resize(PHONE_WIDTH));

    const sheet = screen.getByRole("dialog");
    expect(sheet).toHaveAttribute("aria-modal", "true");
    expect(screen.getByTestId("list").closest("[inert]")).not.toBeNull();
    expect(sheet.contains(document.activeElement)).toBe(true);
    expect(within(sheet).getByRole("button", { name: BACK })).toBeTruthy();

    act(() => viewport.resize(1024));

    expect(sheet).not.toHaveAttribute("aria-modal");
    expect(document.querySelector("[inert]")).toBeNull();
    expect(
      within(sheet).getByRole("button", { name: "Close claim" }),
    ).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: /^Back/ })).toBeNull();
    // The row that opened it is still the one focus returns to.
    await user.keyboard("{Escape}");
    expect(row).toHaveFocus();
  });

  it("given a panel open on the server's render at phone width (a deep link) > then it is drawn as the side panel, so the first paint matches the server and the sheet takes over only once the page runs", () => {
    stubViewportWidth(PHONE_WIDTH);

    const html = renderToString(
      <DetailPanel
        open
        title={TITLES.a}
        closeLabel="Close claim"
        onClose={() => {}}
      >
        <button type="button">Add note</button>
      </DetailPanel>,
    );

    expect(html).toContain('aria-label="Close claim"');
    expect(html).not.toContain(BACK);
    expect(html).not.toContain("data-panel-sheet");
    expect(html).not.toContain("aria-modal");
  });

  it("given the panel open from 768px and the admin typing in a field of it > when the window narrows past 768px (an iPad mini turned to portrait, a split view) and widens again > then focus stays in that field both ways, with what was typed (review round 2 M1)", async () => {
    const viewport = stubViewportWidth(1024);
    const user = userEvent.setup();
    render(<FramedList />);
    await user.click(screen.getByRole("button", { name: "Review Shopee" }));
    const note = screen.getByRole("textbox", { name: "Note" });
    await user.click(note);
    await user.keyboard("Paid twice");

    act(() => viewport.resize(744));

    // The sheet took hold…
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
    expect(screen.getByTestId("list").closest("[inert]")).not.toBeNull();
    // …and left focus in the field: focus already inside is not moved.
    expect(note).toHaveFocus();
    await user.keyboard(" on 12/10");
    expect(note).toHaveValue("Paid twice on 12/10");

    act(() => viewport.resize(1024));

    expect(document.querySelector("[inert]")).toBeNull();
    expect(note).toHaveFocus();
    expect(note).toHaveValue("Paid twice on 12/10");
  });

  it("given focus on Back > when the window widens past 768px and Back goes > then focus moves into the panel, never to the page's body (review L2)", async () => {
    const viewport = stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    render(<FramedList />);
    const row = screen.getByRole("button", { name: "Review Shopee" });
    await user.click(row);
    const sheet = screen.getByRole("dialog");
    within(sheet).getByRole("button", { name: BACK }).focus();

    act(() => viewport.resize(1024));

    expect(document.activeElement).not.toBe(document.body);
    expect(sheet.contains(document.activeElement)).toBe(true);
    // The row that opened it is still the one focus returns to.
    await user.keyboard("{Escape}");
    expect(row).toHaveFocus();
  });
});

/**
 * Two panels in one dock that can both be open, as Invite and Countries
 * could on Admin users from 768px (review L1). The kit must never let two
 * sheets lock each other out, whatever a page does.
 */
function TwoPanels() {
  const [a, setA] = useState(false);
  const [b, setB] = useState(false);
  return (
    <>
      <main>
        <DetailPanelLayer>
          <div data-testid="list">
            <button type="button" onClick={() => setA(true)}>
              Invite an admin
            </button>
            <button type="button" onClick={() => setB(true)}>
              Change countries
            </button>
          </div>
          <DetailPanelDock>
            <DetailPanel open={a} title="Invite" onClose={() => setA(false)}>
              <button type="button">Send invite</button>
            </DetailPanel>
            <DetailPanel open={b} title="Countries" onClose={() => setB(false)}>
              <button type="button">Save countries</button>
            </DetailPanel>
          </DetailPanelDock>
        </DetailPanelLayer>
      </main>
      <nav data-testid="dock">
        <button type="button">More</button>
      </nav>
    </>
  );
}

describe("DetailPanel sheets: two open at once never lock a phone out (review L1)", () => {
  it("given two panels open from 768px > when the window narrows past 768px > then both sheets and both Backs stay live while the list is inert; each Back closes its own, focus never on the body, and nothing stays inert", async () => {
    const viewport = stubViewportWidth(1024);
    const user = userEvent.setup();
    render(<TwoPanels />);
    const openInvite = screen.getByRole("button", { name: "Invite an admin" });
    await user.click(openInvite);
    await user.click(screen.getByRole("button", { name: "Change countries" }));
    expect(screen.getAllByRole("dialog")).toHaveLength(2);

    act(() => viewport.resize(PHONE_WIDTH));

    const invite = screen.getByRole("dialog", { name: "Invite" });
    const countries = screen.getByRole("dialog", { name: "Countries" });
    for (const sheet of [invite, countries]) {
      expect(sheet.closest("[inert]")).toBeNull();
      expect(
        within(sheet).getByRole("button", { name: BACK }).closest("[inert]"),
      ).toBeNull();
    }
    expect(screen.getByTestId("list").closest("[inert]")).not.toBeNull();
    expect(screen.getByTestId("dock").closest("[inert]")).not.toBeNull();
    expect(document.activeElement).not.toBe(document.body);

    // The later one paints on top; its Back closes it alone.
    await user.click(within(countries).getByRole("button", { name: BACK }));

    expect(screen.queryByRole("dialog", { name: "Countries" })).toBeNull();
    // The other sheet still holds the page: the list stays inert under it…
    expect(screen.getByTestId("list").closest("[inert]")).not.toBeNull();
    // …and focus goes into it, since its opener behind it cannot take focus.
    expect(invite.contains(document.activeElement)).toBe(true);

    await user.click(within(invite).getByRole("button", { name: BACK }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[inert]")).toBeNull();
    expect(openInvite).toHaveFocus();
  });

  it("given two sheets > when the one that took hold first closes first > then the list stays inert under the other until it closes too (review round 2 M1)", async () => {
    const viewport = stubViewportWidth(1024);
    const user = userEvent.setup();
    render(<TwoPanels />);
    await user.click(screen.getByRole("button", { name: "Invite an admin" }));
    await user.click(screen.getByRole("button", { name: "Change countries" }));
    // Both take hold in one commit, in the page's order: Invite first.
    act(() => viewport.resize(PHONE_WIDTH));
    const countries = screen.getByRole("dialog", { name: "Countries" });

    await user.click(
      within(screen.getByRole("dialog", { name: "Invite" })).getByRole(
        "button",
        { name: BACK },
      ),
    );

    expect(screen.queryByRole("dialog", { name: "Invite" })).toBeNull();
    expect(screen.getByTestId("list").closest("[inert]")).not.toBeNull();
    expect(screen.getByTestId("dock").closest("[inert]")).not.toBeNull();
    expect(countries.closest("[inert]")).toBeNull();
    expect(liveControlsBehind(countries)).toEqual([]);

    await user.click(within(countries).getByRole("button", { name: BACK }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[inert]")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("given two sheets > when the window narrows, widens and narrows again, then one closes > then the list stays inert under the other: an old let-go never counts twice (review round 2 M1)", async () => {
    const viewport = stubViewportWidth(1024);
    const user = userEvent.setup();
    render(<TwoPanels />);
    await user.click(screen.getByRole("button", { name: "Invite an admin" }));
    await user.click(screen.getByRole("button", { name: "Change countries" }));

    act(() => viewport.resize(PHONE_WIDTH));
    act(() => viewport.resize(1024));
    expect(document.querySelector("[inert]")).toBeNull();
    act(() => viewport.resize(PHONE_WIDTH));
    expect(screen.getByTestId("list").closest("[inert]")).not.toBeNull();

    const invite = screen.getByRole("dialog", { name: "Invite" });
    await user.click(
      within(screen.getByRole("dialog", { name: "Countries" })).getByRole(
        "button",
        { name: BACK },
      ),
    );

    expect(screen.getByTestId("list").closest("[inert]")).not.toBeNull();
    expect(screen.getByTestId("dock").closest("[inert]")).not.toBeNull();
    expect(liveControlsBehind(invite)).toEqual([]);

    await user.click(within(invite).getByRole("button", { name: BACK }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[inert]")).toBeNull();
  });

  it("given two panels in two docks of one page > when the window narrows past 768px > then neither makes the other inert, both Backs work, and the list is inert until both close (review round 2 M1)", async () => {
    const viewport = stubViewportWidth(1024);
    const user = userEvent.setup();
    render(<TwoDocks />);
    await user.click(screen.getByRole("button", { name: "Invite an admin" }));
    await user.click(screen.getByRole("button", { name: "Change countries" }));

    act(() => viewport.resize(PHONE_WIDTH));

    const invite = screen.getByRole("dialog", { name: "Invite" });
    const countries = screen.getByRole("dialog", { name: "Countries" });
    for (const sheet of [invite, countries]) {
      expect(sheet).toHaveAttribute("aria-modal", "true");
      expect(sheet.closest("[inert]")).toBeNull();
      expect(
        within(sheet).getByRole("button", { name: BACK }).closest("[inert]"),
      ).toBeNull();
    }
    expect(screen.getByTestId("list").closest("[inert]")).not.toBeNull();
    expect(screen.getByTestId("dock").closest("[inert]")).not.toBeNull();

    await user.click(within(countries).getByRole("button", { name: BACK }));

    expect(screen.getByTestId("list").closest("[inert]")).not.toBeNull();
    expect(invite.contains(document.activeElement)).toBe(true);

    await user.click(within(invite).getByRole("button", { name: BACK }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[inert]")).toBeNull();
  });
});

/**
 * Two panels, each in its own DetailPanelDock: the kit lets a page do this,
 * so a sheet must find another sheet inside a dock beside its own.
 */
function TwoDocks() {
  const [a, setA] = useState(false);
  const [b, setB] = useState(false);
  return (
    <>
      <main>
        <DetailPanelLayer>
          <div data-testid="list">
            <button type="button" onClick={() => setA(true)}>
              Invite an admin
            </button>
            <button type="button" onClick={() => setB(true)}>
              Change countries
            </button>
          </div>
          <DetailPanelDock>
            <DetailPanel open={a} title="Invite" onClose={() => setA(false)}>
              <button type="button">Send invite</button>
            </DetailPanel>
          </DetailPanelDock>
          <DetailPanelDock>
            <DetailPanel open={b} title="Countries" onClose={() => setB(false)}>
              <button type="button">Save countries</button>
            </DetailPanel>
          </DetailPanelDock>
        </DetailPanelLayer>
      </main>
      <nav data-testid="dock">
        <button type="button">More</button>
      </nav>
    </>
  );
}
