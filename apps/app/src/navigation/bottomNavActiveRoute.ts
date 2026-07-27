import { normalizePathname, sanitizeCallbackPath } from "@mobile/auth/routeGuard";
import { isProfileSectionPath } from "@mobile/navigation/profileSectionNav";

export type BottomNavRouteId = "home" | "golink" | "wallet" | "quest" | "profile";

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
 */
export function bottomNavRouteIdFromPathname(
  pathname: string | null | undefined,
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
  if (path === "/quest" || path.startsWith("/quest/")) {
    return "quest";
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
    return bottomNavRouteIdFromPathname(sanitizeCallbackPath(raw));
  }

  return bottomNavRouteIdFromPathname(path);
}
