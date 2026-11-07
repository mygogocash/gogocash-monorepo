// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import DetailPanel from "./DetailPanel";
import DetailPanelDock, { DetailPanelLayer } from "./DetailPanelDock";

afterEach(() => {
  cleanup();
});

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
});
