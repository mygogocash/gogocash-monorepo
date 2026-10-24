import type { ReactNode } from "react";

/**
 * Where a page puts its DetailPanel so the panel sits under the frame's top
 * bar while the list scrolls (page-patterns, "The side panel").
 *
 * The page scrolls, not the main panel, so the panel lives in a viewport-tall
 * box that sticks under the top bar (whose bottom edge the frame publishes as
 * `--admin-header-bottom`). The box runs one viewport past the page's end, so
 * the panel stays pinned at the bottom of a long list too; the frame's main
 * panel clips that overflow. The empty part of the box lets clicks through to
 * the list. Render it last inside the page's root, which must be `relative`.
 * First built on Missing conversions (Page 5, #3974).
 */
export default function DetailPanelDock({ children }: { children: ReactNode }) {
  return (
    <div
      data-testid="detail-panel-dock"
      className="pointer-events-none absolute inset-x-0 top-0 -bottom-[100dvh]"
    >
      <div className="sticky top-[var(--admin-header-bottom,0px)] h-[calc(100dvh-var(--admin-header-bottom,0px)-0.5rem)]">
        <div className="pointer-events-auto">{children}</div>
      </div>
    </div>
  );
}
