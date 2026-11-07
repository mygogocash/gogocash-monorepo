// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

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

  it.each([
    ["in the frame's panel layer", true],
    ["on a page of its own", false],
  ])(
    "given a window below 768px, %s > then the box is the full-screen sheet's: fixed to the window under the mock banner's inset, over the top bar and the phone dock, its height the window's (#5707 S10)",
    (_where, inLayer) => {
      const dock = (
        <DetailPanelDock>
          <button type="button">Back</button>
        </DetailPanelDock>
      );
      render(inLayer ? <DetailPanelLayer>{dock}</DetailPanelLayer> : dock);

      const pinned = screen.getByRole("button", { name: "Back" }).parentElement
        ?.parentElement as HTMLElement;
      const classes = pinned.className.split(/\s+/);
      expect(classes).toEqual(
        expect.arrayContaining([
          "max-md:fixed",
          "max-md:inset-0",
          "max-md:top-[var(--app-top-inset,0px)]",
          "max-md:z-45",
          "max-md:h-auto",
        ]),
      );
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
    },
  );
});
