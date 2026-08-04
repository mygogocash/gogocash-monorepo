/**
 * Which category chips the category page shows, given the category it is on.
 *
 * #1416 — the chip row renders a FIXED taxonomy
 * (`webCategoryExploreHealthBeauty.categories`) and marks a chip active with
 * `category === activeCategory`. The routes that reach this screen are not
 * constrained to that taxonomy, so when the route param is not in the list NO
 * chip matches: the member sees a row of unselected chips and cannot tell which
 * category they are in. That is indistinguishable from the reported symptom.
 *
 * It is reachable from a shipped link today, not just in theory: the Home
 * "Popular" cards include `{ title: "Beauty", href: "/category/Beauty" }` while
 * the taxonomy contains "Health & Beauty" and no "Beauty".
 *
 * Rather than silently dropping the member's actual category, surface it as its
 * own chip at the START of the row — the ticket's own ask is that the active
 * chip is the reference point and sits at the left. A known category is left
 * exactly as-is, so the ordinary case is untouched.
 *
 * Pure and screen-free on purpose: the chip set is the half of #1416 that can be
 * decided without a designer, and it is testable without mounting React Native.
 */
export function resolveCategoryChips(
  taxonomy: readonly string[],
  activeCategory: string,
): readonly string[] {
  if (!activeCategory || taxonomy.includes(activeCategory)) {
    return [...taxonomy];
  }

  return [activeCategory, ...taxonomy];
}
