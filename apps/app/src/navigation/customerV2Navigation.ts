import { normalizePathname } from "@mobile/auth/routeGuard";

const TAB_ROOTS = new Set(["/", "/discover", "/shops", "/quest", "/profile"]);
const MENU_STACK_ROOTS = new Set(["/coupons", "/wallet", "/login"]);
/** Dock destinations that sit on the root stack beside (tabs). */
const MENU_DESTINATIONS = new Set(["/coupons", "/wallet"]);

/**
 * Keep primary-menu changes from accumulating copies of the tabs and login.
 *
 * Outside (tabs), every dock destination is a POP_TO: it returns to the copy
 * already in the stack, or takes the current screen's place when there is
 * none, so a menu → child → same-menu loop never appends another menu screen.
 * From (tabs) a menu screen is navigated to instead, because POP_TO would
 * replace the tab navigator itself when the menu is not in the stack yet.
 */
export function resolveCustomerV2NavigationAction(
  pathname: string,
  destination: string,
): "navigate" | "dismissTo" | "replace" | "push" {
  const current = normalizePathname(pathname);
  const target = normalizePathname(destination);

  if (
    !TAB_ROOTS.has(current) &&
    (TAB_ROOTS.has(target) || MENU_DESTINATIONS.has(target))
  ) {
    return "dismissTo";
  }
  if (MENU_STACK_ROOTS.has(current)) return "replace";
  if (target === "/login") return "push";
  return "navigate";
}

/**
 * In-page links on v2 screens (More, empty-state CTAs). A (tabs) destination
 * opened from a root-stack screen returns to the existing tab navigator: a
 * push would stack a second (tabs), and with it a second Home. Everything
 * else is a normal forward move.
 */
export function resolveCustomerV2LinkAction(
  pathname: string,
  destination: string,
): "dismissTo" | "push" {
  return TAB_ROOTS.has(normalizePathname(destination)) &&
    !TAB_ROOTS.has(normalizePathname(pathname))
    ? "dismissTo"
    : "push";
}
