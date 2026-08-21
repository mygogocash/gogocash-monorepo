/**
 * Shared layout classes for phone/tablet admin screens.
 * Keep in sync with `docs/DESIGN_SYSTEM.md` (Responsive lists).
 */

/** Sideways scroller for wide tables — the table may be wider; the page must not. */
export const ADMIN_TABLE_SCROLL_CLASS =
  "min-w-0 max-w-full overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch]";

/** Extra bottom padding so the last control sits above the phone/tablet dock. */
export const ADMIN_DOCK_CONTENT_PAD_CLASS =
  "pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] lg:pb-6";

/** Overlay menu and dimmer: below the header, above the dock. Desktop uses lg: overrides. */
export const ADMIN_OVERLAY_GAP_CLASS =
  "top-16 bottom-[calc(5.5rem+env(safe-area-inset-bottom,0px))]";
