/**
 * Per-market mobile chrome. The 4th bottom-nav tab is admin-controlled
 * (`GET /app-chrome?market=`). Home, GoGoLink, Wallet, and Profile stay locked
 * in the compiled binary.
 *
 * Launch market (session) wins over the region picker so a VN account that
 * temporarily browses TH shops still sees that account's chrome, not Thailand's.
 */

import {
  resolveEffectiveMobileNavDensity,
  resolveMobileNavDensity,
  type MobileNavDensity,
  type ResolvedAppChrome,
} from "@gogocash/contracts";
import { resolveCatalogCountry } from "@mobile/i18n/regionCatalogFilter";

const COMPACT_BOTTOM_NAV_HREFS = new Set(["/", "/wallet", "/profile"]);

export const FAVORITES_BOTTOM_NAV_ITEM = {
  label: "Favorites",
  href: "/favorite",
  icon: "favorite",
} as const;

export type MobileBottomNavItem = {
  readonly label: string;
  readonly href: string;
  readonly icon: string;
  readonly emphasized?: boolean;
  /**
   * Where a press lands when that differs from `href`, which stays the tab's
   * identity (selection, re-tap, auth guard). v2 Message is `/wallet` but
   * opens on its Messages tab, because a bare `/wallet` link means cashback
   * history.
   */
  readonly landingHref?: string;
};

export function resolveBottomNavMarket(
  sessionMarket: string | null | undefined,
  region: string,
): string {
  return resolveCatalogCountry(sessionMarket, region);
}

export function isFavoritesBottomNav(
  chrome: Pick<ResolvedAppChrome, "bottom_nav_4"> &
    Partial<Pick<ResolvedAppChrome, "mobile">>,
  userOverride?: unknown,
): boolean {
  if (chrome.bottom_nav_4 !== "favorites") return false;
  return (
    resolveEffectiveMobileNavDensity(
      resolveMobileNavDensity(chrome.mobile?.density),
      userOverride,
    ) === 5
  );
}

function chromeDensity(
  chrome: Pick<ResolvedAppChrome, "bottom_nav_4"> &
    Partial<Pick<ResolvedAppChrome, "mobile">>,
): MobileNavDensity {
  return resolveMobileNavDensity(chrome.mobile?.density);
}

/**
 * Apply density and the 4th-tab overlay. Quest is identified by href, never
 * by position, so hiding GoGoLink cannot shift Favorites onto Wallet.
 *
 * Density 3 is Home · Wallet · Profile. Density 5 keeps GoGoLink and the
 * 4th tab, still honouring their own feature / placement cells.
 */
export function resolveMobileBottomNavItems(
  items: readonly MobileBottomNavItem[],
  chrome: Pick<ResolvedAppChrome, "bottom_nav_4"> &
    Partial<Pick<ResolvedAppChrome, "mobile">>,
): MobileBottomNavItem[] {
  const withFourth = items.flatMap((item) => {
    if (item.href !== "/quest") {
      return [item];
    }
    switch (chrome.bottom_nav_4) {
      case "quest":
        return [item];
      case "favorites":
        return [{ ...FAVORITES_BOTTOM_NAV_ITEM }];
      case "hidden":
        return [];
    }
  });
  if (chromeDensity(chrome) === 3) {
    return withFourth.filter((item) => COMPACT_BOTTOM_NAV_HREFS.has(item.href));
  }
  return withFourth;
}

export function applyGoLinkChrome<T extends { readonly href: string }>(
  items: readonly T[],
  mode: "hidden" | "comingSoon" | "enabled",
): T[] {
  if (mode === "hidden") {
    return items.filter((item) => item.href !== "/golink");
  }
  return [...items];
}

export function filterChromeProfileMenuItems<
  T extends { readonly href: string },
>(
  items: readonly T[],
  chrome: Pick<ResolvedAppChrome, "profile_quest_history">,
): T[] {
  if (chrome.profile_quest_history) {
    return [...items];
  }
  return items.filter((item) => item.href !== "/quest/history");
}
