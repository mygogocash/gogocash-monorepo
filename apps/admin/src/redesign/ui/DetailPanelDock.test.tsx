// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PHONE_WIDTH, stubViewportWidth } from "../testing/narrowViewport";
import DetailPanel from "./DetailPanel";
import DetailPanelDock, { DetailPanelLayer } from "./DetailPanelDock";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The phone sheet's box classes (#5707 S10), all scoped below 768px. */
const PHONE_SHEET_BOX = [
  "max-md:fixed",
  "max-md:inset-0",
  "max-md:top-[var(--app-top-inset,0px)]",
  "max-md:z-45",
  "max-md:h-auto",
];

/** The pinned box's classes around the panel content named `name`. */
function pinnedBox(name: string): string[] {
  const pinned = screen.getByRole("button", { name }).parentElement
    ?.parentElement as HTMLElement;
  return pinned.className.split(/\s+/);
}

describe("DetailPanelDock", () => {
  it("given a panel > then it sits in a box pinned under the frame's top bar", () => {
    render(
      <DetailPanelDock>
        <button type="button">Close claim</button>
      </DetailPanelDock>,
    );

    const dock = screen.getByTestId("detail-panel-dock");
    // Clicks pass through the empty part of the box to the list underneath…
    expect(dock.className).toContain("pointer-events-none");
    const pinned = dock.firstElementChild as HTMLElement;
    // …while the box sticks at the top bar's published bottom edge…
    expect(pinned.className).toContain("sticky");
    expect(pinned.className).toContain("top-[var(--admin-header-bottom,0px)]");
    // …and the panel itself takes clicks again.
    expect(
      screen.getByRole("button", { name: "Close claim" }).parentElement
        ?.className,
    ).toContain("pointer-events-auto");
  });

  it("given the frame's panel layer > then the panel docks there, across the whole area under the top bar, not in the page column (Option2.dc.html)", () => {
    render(
      <DetailPanelLayer>
        <div data-testid="page-column">
          <DetailPanelDock>
            <button type="button">Close claim</button>
          </DetailPanelDock>
        </div>
      </DetailPanelLayer>,
    );

    const layer = screen.getByTestId("detail-panel-layer");
    const close = screen.getByRole("button", { name: "Close claim" });
    // The page column's padding, width cap and entry slide never move it…
    expect(screen.getByTestId("page-column").contains(close)).toBe(false);
    expect(layer.contains(close)).toBe(true);
    // …the layer spans the positioned area edge to edge, from its top…
    expect(layer.className.split(/\s+/)).toEqual(
      expect.arrayContaining([
        "pointer-events-none",
        "absolute",
        "inset-x-0",
        "top-0",
      ]),
    );
    expect(layer.parentElement?.className.split(/\s+/)).toContain("relative");
    // …and the panel still sticks at the top bar's bottom edge.
    const pinned = layer.firstElementChild as HTMLElement;
    expect(pinned.className).toContain("sticky");
    expect(pinned.className).toContain("top-[var(--admin-header-bottom,0px)]");
  });

  it("given a wide window > then an open docked panel keeps its 440px clear of the page, a closed or undocked one does not (#5707 review round 1, L1)", () => {
    // The frame's content shell reserves the panel's width when the
    // `panel-layer` group holds an open DetailPanel in its layer (frameNav,
    // `frameContentShell`, whose class carries this same selector). The test
    // runs the selector with querySelector: happy-dom's `:has()` does not
    // read a descendant combinator inside it.
    const OPEN_IN_LAYER = "[data-panel-layer] [data-detail-panel]";
    function Page({ open, docked }: { open: boolean; docked: boolean }) {
      const panel = (
        <DetailPanel open={open} title="Claim" onClose={() => {}}>
          Body
        </DetailPanel>
      );
      return (
        <DetailPanelLayer>
          <div data-testid="page-column">
            {docked ? <DetailPanelDock>{panel}</DetailPanelDock> : panel}
          </div>
        </DetailPanelLayer>
      );
    }
    const { rerender } = render(<Page open={false} docked />);
    const group = screen.getByTestId("detail-panel-layer")
      .parentElement as HTMLElement;
    expect(group.className.split(/\s+/)).toContain("group/panel-layer");
    expect(group.querySelector(OPEN_IN_LAYER)).toBeNull();

    rerender(<Page open docked />);
    const open = screen.getByRole("dialog", { name: "Claim" });
    expect(group.querySelector(OPEN_IN_LAYER)).toBe(open);

    // A panel drawn in the page column itself reserves nothing.
    rerender(<Page open docked={false} />);
    expect(screen.getByRole("dialog", { name: "Claim" })).toBeTruthy();
    expect(group.querySelector(OPEN_IN_LAYER)).toBeNull();
  });

  it("given a window below 768px in the frame's panel layer > then the box is the full-screen sheet's: fixed to the window under the mock banner's inset, over the top bar and the phone dock, its height the window's (#5707 S10)", () => {
    render(
      <DetailPanelLayer>
        <DetailPanelDock>
          <button type="button">Close claim</button>
        </DetailPanelDock>
      </DetailPanelLayer>,
    );

    const classes = pinnedBox("Close claim");
    expect(classes).toEqual(expect.arrayContaining(PHONE_SHEET_BOX));
    // From 768px it is still the sticky box under the top bar.
    expect(classes).toEqual(
      expect.arrayContaining([
        "sticky",
        "top-[var(--admin-header-bottom,0px)]",
      ]),
    );
    // Every phone class is scoped below 768px, so the desktop box is as before.
    expect(
      classes.filter(
        (name) => /^(fixed|inset-|z-)/.test(name) || name === "h-auto",
      ),
    ).toEqual([]);
  });

  it("given a page of its own (the classic layout, frame off) > then the box stays the sticky one at every width: no window-fixed sheet, since the classic page column keeps a transform that would trap it (review L3)", () => {
    render(
      <DetailPanelDock>
        <button type="button">Close claim</button>
      </DetailPanelDock>,
    );

    const classes = pinnedBox("Close claim");
    expect(classes).toEqual(
      expect.arrayContaining([
        "sticky",
        "top-[var(--admin-header-bottom,0px)]",
      ]),
    );
    expect(classes.filter((name) => name.startsWith("max-md:"))).toEqual([]);
  });

  it("given a page of its own at phone width > when its panel opens > then it is the side panel it was before the sheet: 440px wide, the close icon, no Back, not modal, and nothing around it inert (review L3, round 2 L2)", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    function Page() {
      const [open, setOpen] = useState(false);
      return (
        <div className="relative">
          <header data-testid="classic-header">
            <button type="button">Menu</button>
          </header>
          <button type="button" onClick={() => setOpen(true)}>
            Review Shopee
          </button>
          <DetailPanelDock>
            <DetailPanel
              open={open}
              title="Shopee TH"
              closeLabel="Close claim"
              onClose={() => setOpen(false)}
            >
              <button type="button">Add note</button>
            </DetailPanel>
          </DetailPanelDock>
        </div>
      );
    }
    render(<Page />);
    const row = screen.getByRole("button", { name: "Review Shopee" });

    await user.click(row);

    const panel = screen.getByRole("dialog", { name: "Shopee TH" });
    expect(panel).not.toHaveAttribute("aria-modal");
    expect(within(panel).queryByRole("button", { name: /^Back/ })).toBeNull();
    expect(document.querySelector("[inert]")).toBeNull();
    // Its width is the 440px it was at every width, capped at the column:
    // not the window-wide sheet's below 768px, nor its home-bar padding, so
    // a window 440 to 767px wide still shows the list beside it (review
    // round 2 L2).
    const classes = panel.className.split(/\s+/);
    expect(classes.filter((c) => /(^|:)(min-|max-)?w-/.test(c))).toEqual([
      "w-[440px]",
      "max-w-full",
    ]);
    expect(classes.filter((c) => c.startsWith("max-md:"))).toEqual([]);
    await user.click(
      within(panel).getByRole("button", { name: "Close claim" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(row).toHaveFocus();
  });
});
