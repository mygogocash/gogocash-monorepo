/*
 * The tracking-window wording shared by the shop detail page and the
 * design-mix brand page (screens/guide/brand). Same path as gogocash-v2's
 * split of the screen; the Cashback Tracking Period section itself stays in
 * CustomerShopDetailScreen.tsx.
 */

// Tracking details like "within 30 day" carry a dynamic count, so the catalog
// can't hold every variant — translate the "within"/"day" halves around the
// number; anything else goes through tc() whole.
export function translateTrackingDetail(
  detail: string,
  tc: (s: string) => string,
): string {
  const match = detail.match(/^within (\d+) day$/);
  if (match) {
    return `${tc("within")} ${match[1]} ${tc("day")}`;
  }
  return tc(detail);
}
