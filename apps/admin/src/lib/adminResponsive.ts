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

/**
 * Sticky header bottom in viewport pixels. AppHeader publishes this so the
 * overlay drawer starts *under* the two-row phone/tablet header (hamburger +
 * search), not at a hardcoded `top-16` that sits in the search field.
 */
export const ADMIN_HEADER_BOTTOM_CSS_VAR = "--admin-header-bottom";

export function publishAdminHeaderBottom(headerEl: Element | null): void {
  if (typeof document === "undefined") return;
  if (!headerEl) {
    document.documentElement.style.removeProperty(ADMIN_HEADER_BOTTOM_CSS_VAR);
    return;
  }
  const bottom = Math.max(
    0,
    Math.ceil(headerEl.getBoundingClientRect().bottom),
  );
  document.documentElement.style.setProperty(
    ADMIN_HEADER_BOTTOM_CSS_VAR,
    `${bottom}px`,
  );
}

/**
 * Sidebar right edge in viewport pixels. The sidebar is 290px expanded, 90px
 * collapsed, and off-canvas on a phone, so anything that has to sit beside it
 * cannot hardcode a width. AppSidebarContent publishes the live edge.
 */
export const ADMIN_SIDEBAR_RIGHT_CSS_VAR = "--admin-sidebar-right";

export function publishAdminSidebarRight(sidebarEl: Element | null): void {
  if (typeof document === "undefined") return;
  if (!sidebarEl) {
    document.documentElement.style.removeProperty(ADMIN_SIDEBAR_RIGHT_CSS_VAR);
    return;
  }
  // Off-canvas the sidebar is translated fully left, so its right edge is zero
  // or negative — the content area then starts at the viewport edge.
  const right = Math.max(0, Math.ceil(sidebarEl.getBoundingClientRect().right));
  document.documentElement.style.setProperty(
    ADMIN_SIDEBAR_RIGHT_CSS_VAR,
    `${right}px`,
  );
}

/**
 * A panel that fills the admin content area instead of the viewport: under the
 * live header, beside the sidebar, above the phone dock. Used by editors that
 * used to open as full-screen sheets and hid every other way out of the page.
 */
export const ADMIN_CONTENT_OVERLAY_CLASS =
  "fixed top-[var(--admin-header-bottom,7.5rem)] right-0 left-0 bottom-[calc(5.5rem+env(safe-area-inset-bottom,0px))] lg:bottom-0 lg:left-[var(--admin-sidebar-right,0px)]";

/** Overlay menu and dimmer: below the live header, above the dock. Desktop uses lg: overrides. */
export const ADMIN_OVERLAY_GAP_CLASS =
  "top-[var(--admin-header-bottom,7.5rem)] bottom-[calc(5.5rem+env(safe-area-inset-bottom,0px))]";

/** One-row swipeable section tabs. Wrapping 8–13 labels ate half a phone screen. */
export const ADMIN_SUBNAV_SCROLL_CLASS =
  "flex min-w-0 flex-nowrap gap-0 overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch] border-b border-gray-200 dark:border-gray-800";

export const ADMIN_SUBNAV_TAB_CLASS = "shrink-0 whitespace-nowrap";

/** Keep the selected tab on-screen in the swipe row. */
export function scrollAdminSubnavTabIntoView(el: Element | null): void {
  if (!el || typeof el.scrollIntoView !== "function") return;
  el.scrollIntoView({
    inline: "center",
    block: "nearest",
    behavior: "instant",
  });
}
