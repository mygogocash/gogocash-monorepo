import { chatCallbackQuery } from "@mobile/chat/supportChatLinks";
import {
  mobileParityRoutes,
  type MobileRoute,
} from "@mobile/navigation/routes";

export type AccountDataSource = "backend" | "disabled" | "fixtures";

/**
 * Never a post-login callback: the sign-in routes themselves, and the
 * new-member page (`/welcome`), which greets the account a sign-in just created
 * and would greet a returning member as new if a callbackUrl could send them there.
 */
const nonCallbackPaths = new Set([
  "/auth/callback",
  "/login",
  "/register",
  "/welcome",
]);

export function normalizePathname(pathname: string): string {
  const withoutHash = pathname.split("#")[0] ?? "/";
  const withoutQuery = withoutHash.split("?")[0] ?? "/";
  const withLeadingSlash = withoutQuery.startsWith("/")
    ? withoutQuery
    : `/${withoutQuery}`;
  const withoutTrailingSlash =
    withLeadingSlash.length > 1
      ? withLeadingSlash.replace(/\/+$/, "")
      : withLeadingSlash;

  return withoutTrailingSlash || "/";
}

export function findRouteForPathname(
  pathname: string,
): MobileRoute | undefined {
  const normalizedPathname = normalizePathname(pathname);

  return mobileParityRoutes.find((route) =>
    routePathMatches(route.nativePath, normalizedPathname),
  );
}

export function isProtectedNativePath(pathname: string): boolean {
  return findRouteForPathname(pathname)?.requiresAuth ?? false;
}

export function buildProtectedLoginRedirect(pathname: string): string | null {
  const callbackPath = sanitizeCallbackPath(pathname);

  if (!isProtectedNativePath(callbackPath)) {
    return null;
  }

  return buildLoginRedirectWithCallback(callbackPath);
}

/** Login redirect for any safe in-app return path (including public routes like /shop/:id). */
export function buildLoginRedirectWithCallback(pathname: string): string {
  const callbackPath = sanitizeCallbackPath(pathname);
  return `/login?callbackUrl=${encodeURIComponent(callbackPath)}`;
}

export function isAllowedInternalCallbackPath(
  value: string | null | undefined,
): boolean {
  if (!value) {
    return false;
  }

  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("://") ||
    value.includes("\\") ||
    hasControlCharacter(value)
  ) {
    return false;
  }

  const normalizedPathname = normalizePathname(value);

  if (nonCallbackPaths.has(normalizedPathname)) {
    return false;
  }

  return Boolean(findRouteForPathname(normalizedPathname));
}

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 31 || codePoint === 127;
  });
}

export function sanitizeCallbackPath(
  value: string | null | undefined,
  fallback = "/",
): string {
  if (!isAllowedInternalCallbackPath(value)) {
    return fallback;
  }

  const pathname = normalizePathname(value ?? fallback);
  // The query is dropped, except the few re-validated chat parameters that
  // must survive a login (`/wallet?tab=messages`, `/wallet/support?src=…`;
  // in-app support chat plan §8.2).
  return `${pathname}${chatCallbackQuery(pathname, value ?? "")}`;
}

function routePathMatches(routePath: string, pathname: string): boolean {
  const routeSegments = routePath.split("/").filter(Boolean);
  const pathSegments = pathname.split("/").filter(Boolean);

  if (routePath === "/" || pathname === "/") {
    return routePath === pathname;
  }

  if (routeSegments.length !== pathSegments.length) {
    return false;
  }

  return routeSegments.every((segment, index) => {
    if (segment.startsWith("[") && segment.endsWith("]")) {
      return pathSegments[index].length > 0;
    }

    return segment === pathSegments[index];
  });
}
