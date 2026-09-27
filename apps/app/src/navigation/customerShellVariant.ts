import type { MobileBottomNavItem } from "./bottomNavMarketItems";

export type CustomerShellVariant = "legacy" | "v2";
export function resolveCustomerShellVariant(
  value: unknown,
): CustomerShellVariant {
  return value === "v2" ? "v2" : "legacy";
}

/*
 * Gojek pattern (owner calls 2026-09-27): Home / GoGoLink / Promos / Activity —
 * GoGoLink sits right of Home (paste a shop or product link to earn). Profile is
 * not a bar item: it opens from the avatar at the top right of Home, and
 * /profile stays a (tabs) route with its own auth guard. The v2 icons have
 * their own names so the legacy bar keeps its Tag and Wallet glyphs.
 */
const primaryItems: readonly MobileBottomNavItem[] = [
  { label: "Home", href: "/", icon: "home" },
  { label: "GoGoLink", href: "/golink", icon: "golink" },
  { label: "Promos", href: "/coupons", icon: "promos" },
  { label: "Activity", href: "/wallet", icon: "activity" },
];
export function resolveCustomerV2PrimaryItems(): readonly MobileBottomNavItem[] {
  return primaryItems;
}
