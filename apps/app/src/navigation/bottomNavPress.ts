import { useSyncExternalStore } from "react";

import type { BottomNavRouteId } from "@mobile/navigation/bottomNavActiveRoute";

/**
 * How many times each bottom-bar item has been pressed this session.
 *
 * The bar is our own dock: the (tabs) navigator's tab bar is hidden, and the
 * dock moves with `router.navigate`, so React Navigation's `tabPress` never
 * fires for it. A screen that must tell "the member tapped me in the bar" from
 * "the member came back to me" (Back from a page it opened, which focuses it
 * just the same) reads this count, never focus. Quest uses it to return to
 * Leaderboard on a bar tap (founder, 8 Nov 2026).
 *
 * A count, not an event: a screen remembers the count it last acted on, so a
 * press made while it was not mounted yet is never replayed on mount.
 */
const pressCounts = new Map<BottomNavRouteId, number>();
const listeners = new Set<() => void>();

/** The bar calls this for every item press, before it navigates or hands a re-tap to the screen. */
export function noteBottomNavPress(routeId: BottomNavRouteId): void {
  pressCounts.set(routeId, bottomNavPressCount(routeId) + 1);
  for (const listener of listeners) listener();
}

export function bottomNavPressCount(routeId: BottomNavRouteId): number {
  return pressCounts.get(routeId) ?? 0;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Re-renders only when this item's own count moves; a press on another item does not touch it. */
export function useBottomNavPressCount(routeId: BottomNavRouteId): number {
  const read = () => bottomNavPressCount(routeId);
  return useSyncExternalStore(subscribe, read, read);
}
