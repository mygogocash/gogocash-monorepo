import type { BottomNav4Destination } from "@gogocash/contracts";
import { normalizePathname, sanitizeCallbackPath } from "@mobile/auth/routeGuard";
import { isProfileSectionPath } from "@mobile/navigation/profileSectionNav";
import type { CustomerShellVariant } from "./customerShellVariant";

export type BottomNavRouteId =
  | "home"
  | "coupons"
  | "golink"
  | "wallet"
  | "quest"
  | "favorite"
  | "profile";

/** Tab href → route id for the five bottom-nav items. */
export function bottomNavRouteIdFromHref(href: string): BottomNavRouteId {
  if (href === "/") {
    return "home";
  }
  switch (href) {
    case "/coupons": return "coupons";
    case "/golink": return "golink";
    case "/wallet": return "wallet";
    case "/quest": return "quest";
    case "/favorite": return "favorite";
    case "/profile": return "profile";
    default: return "home";
  }
}

/**
 * The v2 bar is Home / GoGoLink / Quest / Message (Message's route id stays
 * `wallet`). GoGoLink and Quest are their own tabs (owner 2026-09-27), so
 * their routes select them. Me is not on the bar (Profile opens from Home's avatar), so Me's area —
 * /profile, its section pages and Favorites — selects no tab, like any other
 * route outside the bar.
 */
function toV2RouteId(
  routeId: BottomNavRouteId | undefined,
): BottomNavRouteId | undefined {
  switch (routeId) {
    // GoGoLink and Quest are their own v2 tabs (owner 2026-09-27).
    case "favorite":
    case "profile":
      return undefined;
    default:
      return routeId;
  }
}

/**
 * Best-effort tab for a customer pathname. Discovery / shop / unknown routes
 * return undefined (no tab selected) — see #992.
 *
 * `/favorite` is a Profile subpage when the 4th tab is Quest, and a bottom-nav
 * tab when that slot is Favorites. The highlight follows the chrome overlay.
 */
export function bottomNavRouteIdFromPathname(
  pathname: string | null | undefined,
  bottomNav4: BottomNav4Destination = "quest",
  shellVariant: CustomerShellVariant = "legacy",
): BottomNavRouteId | undefined {
  const path = normalizePathname(pathname ?? "");
  if (shellVariant === "v2") {
    // /coupons is the Message module on its Promos tab (owner 2026-09-28),
    // so the bar's Message tab (`/wallet`) stays selected there.
    if (path === "/coupons" || path.startsWith("/coupons/")) return "wallet";
    // /quest and /golink are always on the v2 bar (resolveCustomerV2PrimaryItems
    // ignores the market chrome), so they map directly: the legacy mapping
    // unselects /quest when a market's bottom_nav_4 is favorites or hidden.
    if (path === "/quest" || path.startsWith("/quest/")) return "quest";
    if (path === "/golink" || path.startsWith("/golink/")) return "golink";
    // Home services without a tab of their own keep Home selected. If /quest
    // or /golink mapped to Home, a tap on Quest would leave the marker on Quest
    // while Home read as selected, and tapping Home could not move it back.
    if (["/services", "/shops", "/category"].some((href) => path === href || path.startsWith(`${href}/`))) return "home";
    return toV2RouteId(bottomNavRouteIdFromPathname(path, bottomNav4));
  }
  if (path === "/" || path === "") {
    return "home";
  }
  if (path === "/golink" || path.startsWith("/golink/")) {
    return "golink";
  }
  if (
    path === "/wallet" ||
    path.startsWith("/wallet/") ||
    path === "/withdraw" ||
    path.startsWith("/withdraw/")
  ) {
    return "wallet";
  }
  if (path === "/favorite" || path.startsWith("/favorite/")) {
    return bottomNav4 === "favorites" ? "favorite" : "profile";
  }
  if (path === "/quest" || path.startsWith("/quest/")) {
    return bottomNav4 === "quest" ? "quest" : undefined;
  }
  if (isProfileSectionPath(path)) {
    return "profile";
  }
  return undefined;
}

function firstCallbackParam(
  callbackUrl: string | string[] | null | undefined,
): string | undefined {
  if (Array.isArray(callbackUrl)) {
    const first = callbackUrl[0];
    return typeof first === "string" ? first : undefined;
  }
  return typeof callbackUrl === "string" ? callbackUrl : undefined;
}

/**
 * Selection source of truth for the mobile bottom nav (#992).
 *
 * 1. Explicit `activeRouteId` override (AccountPageShell hubs)
 * 2. On `/login`, the protected tab from `callbackUrl` (never Wallet-from-emphasize)
 * 3. Otherwise pathname → tab (or none)
 */
export function resolveBottomNavActiveRouteId(options: {
  activeRouteId?: BottomNavRouteId | null;
  pathname?: string | null;
  callbackUrl?: string | string[] | null;
  bottomNav4?: BottomNav4Destination | null;
  shellVariant?: CustomerShellVariant;
}): BottomNavRouteId | undefined {
  if (options.activeRouteId) {
    return options.shellVariant === "v2"
      ? toV2RouteId(options.activeRouteId)
      : options.activeRouteId;
  }

  const path = normalizePathname(options.pathname ?? "");
  if (path === "/login") {
    const raw = firstCallbackParam(options.callbackUrl);
    if (!raw?.trim()) {
      return undefined;
    }
    return bottomNavRouteIdFromPathname(
      sanitizeCallbackPath(raw),
      options.bottomNav4 ?? "quest",
      options.shellVariant,
    );
  }

  return bottomNavRouteIdFromPathname(path, options.bottomNav4 ?? "quest", options.shellVariant);
}
