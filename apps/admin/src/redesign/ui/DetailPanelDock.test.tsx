// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import DetailPanelDock from "./DetailPanelDock";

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
});
