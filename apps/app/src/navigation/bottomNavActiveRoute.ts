import type { BottomNav4Destination } from "@gogocash/contracts";
import { normalizePathname, sanitizeCallbackPath } from "@mobile/auth/routeGuard";
import { isProfileSectionPath } from "@mobile/navigation/profileSectionNav";

export type BottomNavRouteId =
  | "home"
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
  return href.replace(/^\//, "") as BottomNavRouteId;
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
): BottomNavRouteId | undefined {
  const path = normalizePathname(pathname ?? "");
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
}): BottomNavRouteId | undefined {
  if (options.activeRouteId) {
    return options.activeRouteId;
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
    );
  }

  return bottomNavRouteIdFromPathname(path, options.bottomNav4 ?? "quest");
}
