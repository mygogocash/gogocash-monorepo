"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * Sticky save bars (UnsavedBar, Create brand's bar, the Sign-in options bar)
 * float over the page's foot. A field that takes focus under one fails WCAG
 * 2.4.11 (Focus Not Obscured), so while a bar shows the window's root carries
 * `--admin-bar-clearance`: the dock, the bar's height, its 16px offset and a
 * 16px gap. globals.css reads it as `scroll-padding-bottom`, so the browser
 * scrolls a focused field clear of the bar (#5705 P1-6).
 *
 * The frame also reads `useStickyBarShowing()`: below 768px it hides the dock
 * while a bar shows, so the bar is the one thing at the foot of the screen.
 */
const BAR_CLEARANCE_VAR = "--admin-bar-clearance";

/** The bar's own offset from the window's bottom, and the gap above it. */
const OFFSET_PX = 16;
const GAP_PX = 16;

const heights = new Map<HTMLElement, number>();
const listeners = new Set<() => void>();
let showing = false;

function publish() {
  const root = document.documentElement;
  if (heights.size === 0) {
    root.style.removeProperty(BAR_CLEARANCE_VAR);
  } else {
    const tallest = Math.max(...heights.values());
    root.style.setProperty(
      BAR_CLEARANCE_VAR,
      `calc(var(--admin-dock-height, 0px) + ${Math.ceil(tallest + OFFSET_PX + GAP_PX)}px)`,
    );
  }
  const next = heights.size > 0;
  if (next !== showing) {
    showing = next;
    for (const listener of listeners) listener();
  }
}

/**
 * A ref for a sticky bar's root element: registers it while it is mounted and
 * keeps its measured height current. The bar draws nothing when it has no
 * content to show, so it is mounted exactly while it is visible.
 */
export function useStickyBar() {
  return useCallback((node: HTMLElement | null) => {
    if (!node) return undefined;
    const measure = () => {
      heights.set(node, node.getBoundingClientRect().height);
      publish();
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(node);
    return () => {
      observer?.disconnect();
      heights.delete(node);
      publish();
    };
  }, []);
}

/** True while any sticky bar is on the page. */
export function useStickyBarShowing(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => showing,
    () => false,
  );
}
