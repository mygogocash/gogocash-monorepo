"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const PanelLayerContext = createContext<HTMLElement | null>(null);

/**
 * The frame's side-panel layer: the main panel's whole width under the top
 * bar, where the boards dock their panel at top 0, right 0 and bottom 0
 * (Option2.dc.html, Missing.dc.html). The page column's padding, width cap and
 * entry slide (a kept transform, which would trap a positioned panel) never
 * move it. The layer runs one viewport past the page's end, so the panel stays
 * pinned at the bottom of a long list too; the main panel clips that overflow.
 * Pages reach it through DetailPanelDock.
 */
export function DetailPanelLayer({ children }: { children: ReactNode }) {
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  return (
    <div className="relative flex min-w-0 flex-auto flex-col">
      <PanelLayerContext.Provider value={layer}>
        {children}
      </PanelLayerContext.Provider>
      <div
        ref={setLayer}
        data-testid="detail-panel-layer"
        className="pointer-events-none absolute inset-x-0 top-0 -bottom-[100dvh]"
      />
    </div>
  );
}

/**
 * Where a page puts its DetailPanel so the panel sits under the frame's top
 * bar while the list scrolls (page-patterns, "The side panel").
 *
 * The page scrolls, not the main panel, so the panel lives in a viewport-tall
 * box that sticks under the top bar (whose bottom edge the frame publishes as
 * `--admin-header-bottom`). Inside the frame the box goes to the frame's
 * DetailPanelLayer. Outside it (a page rendered on its own) the box runs one
 * viewport past the page's end in the page's root, which must be `relative`.
 * The empty part of the box lets clicks through to the list. Render it last
 * inside the page's root. First built on Missing conversions (Page 5, #3974).
 *
 * Below 768px the box is fixed to the whole window instead, under the mock
 * banner's inset and over the top bar and the phone dock (z 45; a Dialog's 50
 * stays above it), so the panel in it is a full-screen sheet (#5707 S10).
 * Empty, it still lets every press through.
 */
export default function DetailPanelDock({ children }: { children: ReactNode }) {
  const layer = useContext(PanelLayerContext);
  const pinned = (
    <div className="sticky top-[var(--admin-header-bottom,0px)] h-[calc(100dvh-var(--admin-header-bottom,0px)-var(--admin-dock-height,0px)-0.5rem)] max-md:fixed max-md:inset-0 max-md:top-[var(--app-top-inset,0px)] max-md:z-45 max-md:h-auto">
      <div className="pointer-events-auto">{children}</div>
    </div>
  );
  if (layer) return createPortal(pinned, layer);
  return (
    <div
      data-testid="detail-panel-dock"
      className="pointer-events-none absolute inset-x-0 top-0 -bottom-[100dvh]"
    >
      {pinned}
    </div>
  );
}
